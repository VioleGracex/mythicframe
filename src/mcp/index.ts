import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
} from "@modelcontextprotocol/sdk/types.js";
import {
  buildIllustrationPrompt,
  buildUIReimaginePrompt,
  buildClothesPrompt,
  buildMapGridPrompt,
  buildPoseStudioPrompt,
  buildSpriteSheetPromptsPrompt,
  buildFramePrompt,
  buildBackgroundAssetPrompt,
  buildExtractClothesPrompt,
  buildCardSuggestionsPrompt,
  buildPropsExtractionPrompt,
  resolveArtStyleSnippet
} from "../services/promptTemplates.js";
import { GameContext, BackgroundConfig, MapGridConfig, PoseData } from "../types.js";
import { ART_STYLES } from "../constants/artStyles.js";
import { MCP_MANUAL } from "./manual.js";
import { keyColors, KeyColorChoice } from "../utils/keyColor.js";
import { healCutout, HEAL_KEYS } from "./healCutout.js";

// Where MythicFrame is installed (outputs/, package.json). Not the caller's project.
const mythicRoot = (): string => process.env.MYTHICFRAME_ROOT ||
  (fs.existsSync(path.join(process.cwd(), 'package.json')) ? process.cwd() : path.resolve(path.dirname(process.argv[1] || process.cwd()), '..'));

// One version for the app and its MCP server: read from MythicFrame's package.json.
const MCP_VERSION: string = (() => {
  try { return JSON.parse(fs.readFileSync(path.join(mythicRoot(), 'package.json'), 'utf8')).version || '0.0.0'; }
  catch { return '0.0.0'; }
})();

const server = new Server(
  {
    name: "mythic-advanced-mcp",
    version: MCP_VERSION,
  },
  {
    capabilities: {
      tools: {},
    },
    instructions: MCP_MANUAL,
  }
);

import fs from "fs";
import path from "path";
import { spawn } from "child_process";
import {
  checkMythicStatus,
  launchMythicServer,
  controlMythicServer,
  openBEITab,
  scanBEIAccounts,
  generateWithBEI,
  getMythicSettings,
  setActiveBEITab,
  switchAndVerifyBEITab,
  fetchBEILibraryAssets,
  saveLibraryAssetToFile,
  queryBEIText,
  executeBeiEditorAction,
  resolveCallerProject
} from "./beiClient.js";

const GEMINI_IMAGE_MODEL = "gemini-3.1-flash-image";
const SUPPORTED_ASPECT_RATIOS = ['1:1', '2:3', '3:2', '3:4', '4:3', '4:5', '5:4', '9:16', '16:9', '21:9'];

/** Rejects unknown ratios instead of silently rendering 1:1. */
function validateAspectRatio(ratio?: string): string {
  const r = (ratio || '1:1').split(' ')[0].trim();
  if (!SUPPORTED_ASPECT_RATIOS.includes(r)) {
    throw new Error(`Unsupported aspectRatio '${ratio}'. Use one of: ${SUPPORTED_ASPECT_RATIOS.join(', ')}.`);
  }
  return r;
}

/** Output of every prepare_* tool: the prompt plus how to render it. Nothing is generated. */
const formatPreparedImagePrompt = (promptStr: string, aspectRatio: string, note = '') =>
  `IMAGE PROMPT READY (nothing generated yet).\n\n` +
  `To render it, call mythic_bei_generate (or mythic_smart_generate) with rawPrompt: true and aspectRatio: '${aspectRatio}'. Pass every reference image as a file path in 'images' (exact name).${note ? `\n${note}` : ''}\n\n` +
  `---START PROMPT---\n${promptStr}\n---END PROMPT---`;

// Helper to format output instructions for image generation
const executeImageGeneration = async (promptStr: string, aspectRatio: string = "1:1", toolName: string, apiKey?: string) => {
    const effectiveKey = apiKey || process.env.GEMINI_API_KEY;
    if (!effectiveKey) {
        // Fallback: Check if BEI extension bridge is available
        const status = await checkMythicStatus();
        if (status.beiConnected && status.tabs.some(t => t.target === 'gemini' || t.target === 'chatgpt')) {
            const beiRes = await generateWithBEI({
                prompt: promptStr,
                aspectRatio,
                target: 'gemini'
            });
            const formattedPath = beiRes.filePath.replace(/\\/g, '/');
            return `IMAGE GENERATED SUCCESSFULLY VIA BEI!\n\nAgent, the image has been generated using Browser Extension Interface (BEI) with active Google Gemini session and saved here: ${beiRes.filePath}\n\nPlease embed this image for the user, AND provide a clickable markdown link [${path.basename(beiRes.filePath)}](file:///${formattedPath}) so they can easily open it!`;
        }

        throw new Error(
            "Missing geminiApiKey and no active BEI browser session connected.\n" +
            "Options to generate:\n" +
            "1. Pass 'geminiApiKey' or set GEMINI_API_KEY in .env.local (link: https://ai.google.dev/gemini-api/docs/api-key).\n" +
            "2. Ensure MythicFrame is running (use 'mythic_launch_server') and open Google Gemini in Chrome with the BEI extension."
        );
    }
    const model = process.env.MYTHIC_GEMINI_IMAGE_MODEL || GEMINI_IMAGE_MODEL;
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`;
    const body = {
      contents: [{ role: "user", parts: [{ text: promptStr }] }],
      generationConfig: { responseModalities: ["IMAGE"], imageConfig: { aspectRatio: validateAspectRatio(aspectRatio) } }
    };

    try {
        const response = await fetch(url, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'x-goog-api-key': effectiveKey },
            body: JSON.stringify(body),
            signal: AbortSignal.timeout(180000)
        });
        if (!response.ok) {
            const errorText = await response.text();
            throw new Error(`Gemini API Error (${response.status}): ${errorText.slice(0, 500)}`);
        }
        const data: any = await response.json();
        const parts: any[] = data?.candidates?.[0]?.content?.parts || [];
        const imagePart = parts.find(p => p?.inlineData?.data || p?.inline_data?.data);
        const inline = imagePart?.inlineData || imagePart?.inline_data;
        if (!inline?.data) {
            const textReply = parts.map(p => p?.text).filter(Boolean).join(' ').slice(0, 300);
            throw new Error(`Gemini returned no image${textReply ? `: ${textReply}` : ''}`);
        }
        const mime: string = inline.mimeType || inline.mime_type || 'image/png';
        const ext = mime.includes('jpeg') ? 'jpg' : mime.includes('webp') ? 'webp' : 'png';

        const outDir = path.join(mythicRoot(), "outputs");
        if (!fs.existsSync(outDir)) fs.mkdirSync(outDir, { recursive: true });

        const fileName = `${toolName}_${Date.now()}.${ext}`;
        const filePath = path.join(outDir, fileName);

        fs.writeFileSync(filePath, Buffer.from(inline.data, 'base64'));
        return `IMAGE GENERATED SUCCESSFULLY!\n\nAgent, the image has been generated with the Gemini API (${model}) and saved here: ${filePath}\n\nPlease embed this image for the user, AND provide a clickable markdown link [${fileName}](file:///${filePath.replace(/\\/g, '/')}) so they can easily open it!`;
    } catch (e: any) {
        throw new Error(`Failed to generate Gemini image: ${e.message}`);
    }
};

// Helper to format output instructions for text generation
const formatTextInstruction = (promptStr: string) => {
    return `PROMPT OPTIMIZED SUCCESSFULLY!\n\nAGENT INSTRUCTION: Now, use your internal LLM reasoning to directly answer the user using the following prompt.\n\n---START PROMPT---\n${promptStr}\n---END PROMPT---`;
};

// Default empty structures to prevent null errors
const defaultGameContext: GameContext = { setting: "", tone: "" } as any;
const defaultBgConfig: BackgroundConfig = { mode: "auto", color: "#FFFFFF" } as any;

function getProjectConfig(): {
  projectName?: string;
  gameContext?: GameContext;
  activeArtStyle?: { id?: string; name?: string; promptSnippet?: string };
  customStyles?: any[];
} {
  // The caller's own project file wins (same file mythic_apply_art_style writes to).
  const caller = resolveCallerProject();
  if (caller.config) return caller.config;

  // No project file in the caller's folder: keep MythicFrame's own settings (styles,
  // autoExecute...) but never borrow its project name.
  const projectFile = path.join(mythicRoot(), "mythic_project.json");
  if (fs.existsSync(projectFile)) {
    try {
      return { ...JSON.parse(fs.readFileSync(projectFile, "utf8")), projectName: caller.projectName };
    } catch (e) {}
  }
  return { projectName: caller.projectName, gameContext: defaultGameContext };
}

function getActiveGameContext(): GameContext {
  const cfg = getProjectConfig();
  return cfg.gameContext || defaultGameContext;
}

/** The mythic_project.json the art-style tools read AND write: the caller's project file (same one getProjectConfig reads). */
function projectFilePath(): string {
  return resolveCallerProject().configFile || path.join(process.cwd(), "mythic_project.json");
}

/** Reads the project file; a corrupt file is an error (never silently overwritten with {}). */
function readProjectFile(file: string): any {
  if (!fs.existsSync(file)) return {};
  const text = fs.readFileSync(file, "utf8");
  try { return JSON.parse(text); }
  catch (e: any) { throw new Error(`${file} is not valid JSON (${e.message}). Fix or remove it before changing styles.`); }
}

/** Maps user/background-mode strings onto the app's BackgroundConfig modes. */
const KEY_COLOR_DESC = "Cutout background color: 'auto' (default) picks the easiest one to remove for this subject; or 'green', 'blue', 'magenta', 'white', '#RRGGBB'. Set it only when the user asks for a color.";

/** The key color for a cutout: the caller's choice, a color named in the prompt, or the best one for the subject's color words. */
function chooseKeyColor(args: any, text: string): KeyColorChoice {
  const asked = typeof args.keyColor === 'string' ? args.keyColor.trim() : '';
  if (asked && asked.toLowerCase() !== 'auto' && !keyColors.parseColor(asked)) {
    throw new Error(`keyColor '${asked}' is not a known color. Use 'auto', 'green', 'blue', 'magenta', 'white', 'black' or '#RRGGBB'. Nothing was sent.`);
  }
  return keyColors.pick({ text, keyColor: asked });
}

/** Background settings of the prepare_* and batch tools. */
function toolBgConfig(args: any, text: string, color = '#FFFFFF'): BackgroundConfig {
  const mode = toBgMode(args.backgroundMode);
  return { mode, color, keyColor: mode === 'transparent' || mode === 'transparent_neo' ? chooseKeyColor(args, text).hex : undefined } as any;
}

const cutoutNote = (args: any, bg: BackgroundConfig): string => {
  if (bg.mode !== 'transparent' && bg.mode !== 'transparent_neo') return '';
  const asked = keyColors.parseColor(args.keyColor);
  return `It targets a flat ${keyColors.describe(bg.keyColor!)} cutout background: also pass transparentBackground: true${asked ? ` and keyColor: '${asked}'` : ' (the color is then checked against the reference images)'}.`;
};

function toBgMode(mode?: string, fallback: string = 'transparent'): any {
  const m = (mode || fallback).toLowerCase().replace(/\s+/g, '_').replace(/-/g, '_');
  if (m === 'ai_decides' || m === 'auto') return 'auto';
  const allowed = ['solid', 'scene', 'none', 'pattern', 'transparent', 'transparent_neo', 'prompt_only', 'auto'];
  return allowed.includes(m) ? m : fallback;
}

function resolveProjectArtStyle(styleInput?: string): string {
  const cfg = getProjectConfig();
  return resolveArtStyleSnippet(styleInput, cfg.activeArtStyle, cfg.projectName, cfg.customStyles);
}

const PREP = "Returns an image prompt only (nothing is generated); render it with mythic_bei_generate and rawPrompt: true.";
const ASPECT_DESC = "One of '1:1', '2:3', '3:2', '3:4', '4:3', '4:5', '5:4', '9:16', '16:9', '21:9'.";
const BG_MODES = ["transparent", "transparent_neo", "solid", "scene", "pattern", "none", "prompt_only", "auto"];
const FRAMINGS = ["extreme_close_up", "big_close_up", "close_up", "medium_close_up", "bust_shot", "medium_shot", "medium_long_shot", "three_quarter_shot", "american_shot", "full_shot", "long_shot", "extreme_long_shot", "very_wide_shot"];

function getToolList(): { tools: any[] } {
  return {
    tools: [
      {
        name: "mythic_help",
        description: "Returns the MythicFrame manual: exact argument names and types, how to pass reference images (always in `images`), chat modes, response and error formats. Read it once before the first generation.",
        inputSchema: { type: "object", properties: {}, additionalProperties: false }
      },
      {
        name: "prepare_illustration_prompt",
        description: `${PREP} Character, creature or scene illustration, with pose, look target, expression, viewpoint, framing, chibi and biological-eraser options.`,
        inputSchema: {
          type: "object",
          additionalProperties: false,
          properties: {
            prompt: { type: "string", description: "Base character, creature, or scene prompt" },
            aspectRatio: { type: "string", description: ASPECT_DESC },
            style: { type: "string", description: "Art style snippet or style ID (e.g. 'arknights_tactical', 'pixel_art'); defaults to the project's active style" },
            viewpoint: { type: "string", enum: ["front", "back", "side", "three-quarter", "top-down", "high-angle", "low-angle", "isometric", "cinematic"], description: "Camera viewpoint" },
            framing: { type: "string", enum: FRAMINGS, description: "Shot distance, from extreme close-up to very wide shot" },
            characterPose: { type: "string", description: "Pose/action, e.g. 'standing heroic with sword raised'" },
            lookTarget: { type: "string", description: "Where the subject looks: 'at camera', 'away', 'up', 'down', ..." },
            expression: { type: "string", description: "Facial expression, e.g. 'stoic', 'fierce grin'" },
            backgroundMode: { type: "string", enum: BG_MODES, description: "Background handling (default 'transparent' = flat key color for cutout)" },
            keyColor: { type: "string", description: KEY_COLOR_DESC },
            backgroundColor: { type: "string", description: "Hex color when backgroundMode is 'solid', e.g. '#1A1A2E'" },
            chibiMode: { type: "boolean", description: "Enable chibi styling; chibiRatio picks the proportion" },
            chibiRatio: { type: "string", enum: ["1:1", "1:2", "1:4"], description: "'1:1' 2-head, '1:2' 3-head (default), '1:4' 4-head" },
            noCharacters: { type: "boolean", description: "Remove all people, creatures and animals (environments, props, icons)" },
            biologicalEraser: { type: "boolean", description: "Erase skin, face, hair and body: hollow 'ghost' equipment/clothing asset" },
            depthAware: { type: "boolean", description: "3D spatial depth, scale, occlusion and ground-plane rules. Omit for auto-detect; true to force on; false to disable." },
            depthPlan: { type: "string", description: "Optional explicit foreground/midground/background layout hint, e.g. 'FG: warrior right; MG: bear center; BG: courtyard wall'" }
          },
          required: ["prompt"],
        },
      },
      {
        name: "prepare_ui_reimagine_prompt",
        description: `${PREP} Restyles a game UI/HUD screenshot (pass the screenshot as images to mythic_bei_generate).`,
        inputSchema: {
          type: "object",
          additionalProperties: false,
          properties: {
            prompt: { type: "string", description: "What the new UI should look like" },
            style: { type: "string", description: "Art style snippet or style ID" },
            uiMood: { type: "string", description: "Mood, e.g. 'dark gothic', 'cozy farming'" },
            uiArchetype: { type: "string", description: "Structural framework, e.g. 'mmo-hud', 'card-battler'" },
            uiMaterial: { type: "string", description: "Surface material, e.g. 'brushed-metal', 'parchment'" },
            changeBackground: { type: "boolean", description: "Also repaint the background art (default false: keep the art, restyle UI only)" },
            lockPositions: { type: "boolean", description: "Keep every UI element in its exact position" },
            aspectRatio: { type: "string", description: `${ASPECT_DESC} Default '16:9'.` }
          },
          required: ["prompt"],
        },
      },
      {
        name: "prepare_clothes_prompt",
        description: `${PREP} Clothes Designer: an outfit worn by a character, or a hollow 'ghost' garment asset.`,
        inputSchema: {
          type: "object",
          additionalProperties: false,
          properties: {
            prompt: { type: "string", description: "Garments, fabrics and colors" },
            style: { type: "string", description: "Art style snippet or style ID" },
            renderMode: { type: "string", enum: ["character", "asset"], description: "'character' = worn; 'asset' = hollow ghost clothes, no body" },
            lockPose: { type: "boolean", description: "Keep the reference character's pose (default true)" },
            layout: { type: "string", enum: ["single", "spread"], description: "'single' view or 'spread' multi-view fashion sheet" },
            framing: { type: "string", enum: FRAMINGS, description: "Shot distance (default 'full_shot')" },
            backgroundMode: { type: "string", enum: BG_MODES, description: "Default 'transparent'" },
            keyColor: { type: "string", description: KEY_COLOR_DESC },
            aspectRatio: { type: "string", description: ASPECT_DESC }
          },
          required: ["prompt"],
        },
      },
      {
        name: "prepare_map_grid_prompt",
        description: `${PREP} Tile/grid-aligned game map (top-down or isometric), environment only.`,
        inputSchema: {
          type: "object",
          additionalProperties: false,
          properties: {
            prompt: { type: "string", description: "Map content, e.g. 'swamp village with docks'" },
            style: { type: "string", description: "Art style snippet or style ID" },
            viewMode: { type: "string", enum: ["top-down", "isometric"], description: "Default 'isometric'" },
            gridWidth: { type: "number", description: "Tiles across (default 10)" },
            gridHeight: { type: "number", description: "Tiles down (default 10)" },
            primaryColor: { type: "string", description: "Dominant terrain hex color" },
            aspectRatio: { type: "string", description: `${ASPECT_DESC} Default '16:9'.` }
          },
          required: ["prompt"],
        },
      },
      {
        name: "prepare_pose_studio_prompt",
        description: `${PREP} Character in a specific pose. Pass joints for a skeletal guide, or describe the pose in the prompt.`,
        inputSchema: {
          type: "object",
          additionalProperties: false,
          properties: {
            prompt: { type: "string", description: "Character and pose description" },
            style: { type: "string", description: "Art style snippet or style ID" },
            joints: {
              type: "array",
              description: "Optional skeleton: joint positions as percentages (0-100) of image width/height",
              items: { type: "object", properties: { name: { type: "string" }, x: { type: "number" }, y: { type: "number" } }, required: ["name", "x", "y"] }
            },
            backgroundMode: { type: "string", enum: BG_MODES, description: "Default 'transparent'" },
            keyColor: { type: "string", description: KEY_COLOR_DESC },
            aspectRatio: { type: "string", description: ASPECT_DESC }
          },
          required: ["prompt"],
        },
      },
      {
        name: "prepare_sprite_sheet_prompts",
        description: "Returns a text prompt (for you to answer with your own reasoning) that produces a list of sprite-sheet poses for a character. No image is generated.",
        inputSchema: {
          type: "object",
          additionalProperties: false,
          properties: {
            prompt: { type: "string", description: "Character description" },
            frameCount: { type: "number", description: "Number of frames (1-32)" }
          },
          required: ["prompt", "frameCount"],
        },
      },
      {
        name: "prepare_frame_prompt",
        description: `${PREP} Card frame or UI border.`,
        inputSchema: {
          type: "object",
          additionalProperties: false,
          properties: {
            prompt: { type: "string", description: "Frame description" },
            style: { type: "string", description: "Art style snippet or style ID" },
            elements: { type: "array", items: { type: "string" }, description: "Elements to include, e.g. ['name_banner', 'mana_cost', 'rarity_gem']" },
            aspectRatio: { type: "string", description: `${ASPECT_DESC} Default '2:3'.` }
          },
          required: ["prompt", "elements"],
        },
      },
      {
        name: "prepare_background_asset_prompt",
        description: `${PREP} Background or pattern asset (no characters unless asked).`,
        inputSchema: {
          type: "object",
          additionalProperties: false,
          properties: {
            prompt: { type: "string", description: "Background description" },
            style: { type: "string", description: "Art style snippet or style ID" },
            patternType: { type: "string", description: "e.g. 'scene', 'texture', 'tileable', 'gradient'" },
            aspectRatio: { type: "string", description: `${ASPECT_DESC} Default '16:9'.` }
          },
          required: ["prompt", "patternType"],
        },
      },
      {
        name: "prepare_extract_clothes_prompt",
        description: `${PREP} Removes the body from a character image and keeps only the outfit. Pass the character image in images when you call mythic_bei_generate.`,
        inputSchema: {
          type: "object",
          additionalProperties: false,
          properties: {
            backgroundMode: { type: "string", enum: BG_MODES, description: "Default 'transparent'" },
            keyColor: { type: "string", description: KEY_COLOR_DESC },
            backgroundColor: { type: "string", description: "Hex color when backgroundMode is 'solid'" }
          },
          required: [],
        },
      },
      {
        name: "prepare_card_suggestions_prompt",
        description: "Returns a text prompt (for you to answer with your own reasoning) that suggests TCG card names and effects for a piece of art. No image is generated.",
        inputSchema: {
          type: "object",
          additionalProperties: false,
          properties: {
            artPrompt: { type: "string", description: "Description of the card art" },
            currentName: { type: "string", description: "Current card name, if any" }
          },
          required: ["artPrompt"],
        },
      },
      {
        name: "mythic_batch_generate",
        description: "Generates a batch of images (every subject x every variation) through the free pollinations.ai web API, saved under outputs/batch. Max 20 images per call. Lower quality than BEI; use mythic_bei_generate for final art.",
        inputSchema: {
          type: "object",
          additionalProperties: false,
          properties: {
            subjects: { type: "array", items: { type: "string" }, description: "Character prompts" },
            variations: { type: "array", items: { type: "string" }, description: "Per-subject variations: any framing id (e.g. 'full_shot', 'medium_shot', 'bust_shot') or 'chibi'" },
            aspectRatio: { type: "string", description: ASPECT_DESC },
            style: { type: "string", description: "Art style snippet or style ID" },
            backgroundMode: { type: "string", enum: BG_MODES },
            keyColor: { type: "string", description: KEY_COLOR_DESC },
            backgroundColor: { type: "string" },
            chibiRatio: { type: "string", enum: ["1:1", "1:2", "1:4"] }
          },
          required: ["subjects", "variations"],
        },
      },
      {
        name: "mythic_status",
        description: "Checks the MythicFrame web server and BEI browser bridge, and lists open Gemini/ChatGPT tabs, logged-in accounts and available image engines.",
        inputSchema: { type: "object", additionalProperties: false, properties: {}, required: [] }
      },
      {
        name: "mythic_launch_server",
        description: "Starts the MythicFrame server (web UI + BEI bridge) if it is offline and waits up to 30s for it to answer.",
        inputSchema: { type: "object", additionalProperties: false, properties: {}, required: [] }
      },
      {
        name: "mythic_restart_server",
        description: "Restarts or stops the MythicFrame server (web UI + BEI bridge), e.g. after code updates or when it misbehaves. Refused while generation jobs are running, unless allResultsBugged is true (every recent result was wrong, so running jobs are not worth keeping). Never use it just to retry one failed job.",
        inputSchema: { type: "object", additionalProperties: false, properties: {
          action: { type: "string", enum: ["restart", "stop"], description: "Default 'restart'" },
          allResultsBugged: { type: "boolean", description: "true only if every recent result was bugged; allows restarting while jobs are running (they are cancelled)" },
          reason: { type: "string", description: "Short reason, logged" }
        }, required: [] }
      },
      {
        name: "mythic_open_tab",
        description: "Opens or focuses a Google Gemini or ChatGPT tab in Chrome via BEI so the user can log in.",
        inputSchema: {
          type: "object",
          additionalProperties: false,
          properties: {
            target: { type: "string", enum: ["gemini", "chatgpt"], description: "Default 'gemini'" },
            accountSlot: { type: "number", description: "Account slot (default 0)" }
          },
          required: []
        }
      },
      {
        name: "mythic_scan_accounts",
        description: "Detects all Google accounts logged in to Chrome (slots /u/0/ to /u/3/) in the background via BEI.",
        inputSchema: { type: "object", additionalProperties: false, properties: {}, required: [] }
      },
      {
        name: "mythic_set_active_tab",
        description: "Makes the Gemini/ChatGPT tab the active tab in its window (prevents background throttling). Use mythic_switch_and_verify_tab to also check generation state and harvest an image.",
        inputSchema: {
          type: "object",
          additionalProperties: false,
          properties: {
            target: { type: "string", enum: ["gemini", "chatgpt"], description: "Default 'gemini'" },
            accountSlot: { type: "number", description: "Account slot (default 0)" }
          },
          required: []
        }
      },
      {
        name: "mythic_switch_and_verify_tab",
        description: "Activates the Gemini/ChatGPT tab, reports whether it is still generating, and saves any finished image found on the page.",
        inputSchema: {
          type: "object",
          additionalProperties: false,
          properties: {
            target: { type: "string", enum: ["gemini", "chatgpt"], description: "Default 'gemini'" },
            accountSlot: { type: "number", description: "Account slot (default 0)" },
            tabId: { type: "number", description: "Optional specific tab ID" },
            bringTabToFront: { type: "boolean", description: "Also bring the window to the foreground (default false)" }
          },
          required: []
        }
      },
      {
        name: "mythic_fetch_library_assets",
        description: "Lists images from the Gemini web Library (/library), optionally filtered by keyword, and can download the newest match to outputs/bei/.",
        inputSchema: {
          type: "object",
          additionalProperties: false,
          properties: {
            accountSlot: { type: "number", description: "Google account slot (default 0)" },
            limit: { type: "number", description: "Assets to return (default 5, max 50)" },
            searchQuery: { type: "string", description: "Keywords to filter by prompt/alt text" },
            downloadLatest: { type: "boolean", description: "Download the first match and return a local file link" },
            target: { type: "string", enum: ["gemini"], description: "Only 'gemini' has a Library. Default 'gemini'." }
          },
          required: []
        }
      },
      {
        name: "mythic_bei_generate",
        description: "Generates or edits an image through the BEI browser extension using the user's logged-in Gemini or ChatGPT session (no API key). Plain prompts are wrapped with MythicFrame's project context and style; pass rawPrompt: true to send a prompt from a prepare_* tool unchanged.",
        inputSchema: {
          type: "object",
          additionalProperties: false,
          properties: {
            prompt: { type: "string", description: "Image prompt" },
            rawPrompt: { type: "boolean", description: "Send the prompt exactly as given (use for prepare_* output). Default false." },
            aspectRatio: { type: "string", description: `${ASPECT_DESC} Default '1:1'.` },
            target: { type: "string", enum: ["gemini", "chatgpt"], description: "Default 'gemini'" },
            accountSlot: { type: "number", description: "Pin a Google account slot (default: Pro-first automatic choice)" },
            preferredEmail: { type: "string", description: "Route to this account email" },
            images: { type: "array", items: { type: "string" }, description: "REFERENCE IMAGES GO HERE AND ONLY HERE. Array of absolute file paths (or data:image URIs), one per image; images[0] is the main subject. Never use another argument name or only mention the image in the prompt. Check 'References sent: N' in the result." },
            noReferences: { type: "boolean", description: "true only if the prompt mentions an image but none is meant to be sent. Default false." },
            style: { type: "string", description: "Art style snippet or style ID (ignored with rawPrompt)" },
            quality: { type: "string", enum: ["standard", "high", "ultra_original"], description: "'ultra_original' full-res master (default), 'high' 2K, 'standard' preview" },
            transparentBackground: { type: "boolean", description: "Isolate the subject on a flat key color for background removal. The color is chosen for the subject unless keyColor or the prompt names one." },
            cleanBackground: { type: "boolean", description: "Alias for transparentBackground" },
            keyColor: { type: "string", description: KEY_COLOR_DESC },
            chatSessionMode: { type: "string", enum: ["same_chat", "temporary_chat", "new_chat"], description: "You decide per job. 'same_chat': next variation of the same character/scene, reuses the thread (default). 'new_chat': a different subject, after a refusal, a stale result, or when the reported Chat ID is not the one you expect. References are always uploaded and confirmed in the chat the prompt is sent in; if the tab leaves that chat before send, the job fails without sending (no quota used)." },
            resolution: { type: "string", description: "Optional. Images only (not supported for GIF/animate). Value to pick in Gemini's Resolution menu (e.g. '1K' or '2K'). Checked before send." },
            format: { type: "string", description: "Optional. Value to pick in Gemini's Format menu (as shown there). Checked before send." },
            projectId: { type: "string", description: "Short label for the project or subject, e.g. 'harpy-sniper'. Keep it the same while iterating on one subject; use a new one for unrelated work, which always starts a new chat. Default: the caller's project folder name." },
            dispatchMode: { type: "string", enum: ["single", "multi"], description: "'multi' spreads batch work across idle accounts; default 'single'" },
            mode: { type: "string", enum: ["image", "gif", "animate", "restyle", "design", "visualize"], description: "'image' (default); 'gif' animated GIF; 'animate' animates the reference; 'restyle' re-renders the reference; 'design' graphic/layout; 'visualize' explanatory visual" },
            depthAware: { type: "boolean", description: "3D spatial depth, scale, occlusion and ground-plane rules. Omit for auto-detect; true to force on; false to disable." },
            depthPlan: { type: "string", description: "Optional explicit foreground/midground/background layout hint (ignored with rawPrompt)." },
            timeoutSeconds: { type: "number", description: "Default 480. Use 600+ for gif/animate." }
          },
          required: ["prompt"]
        }
      },
      {
        name: "mythic_smart_generate",
        description: "Generates an image with the best available engine: BEI browser session first, then the Gemini API key. engine: 'prompt-only' returns the assembled prompt without generating.",
        inputSchema: {
          type: "object",
          additionalProperties: false,
          properties: {
            prompt: { type: "string", description: "Image prompt" },
            rawPrompt: { type: "boolean", description: "Send the prompt exactly as given (use for prepare_* output)" },
            engine: { type: "string", enum: ["auto", "bei", "gemini-api", "prompt-only"], description: "Default 'auto'" },
            geminiApiKey: { type: "string", description: "Gemini API key for the gemini-api route (else GEMINI_API_KEY)" },
            aspectRatio: { type: "string", description: `${ASPECT_DESC} Default '1:1'.` },
            style: { type: "string", description: "Art style snippet or style ID" },
            transparentBackground: { type: "boolean", description: "Isolate the subject on a flat key color for background removal. The color is chosen for the subject unless keyColor or the prompt names one." },
            cleanBackground: { type: "boolean", description: "Alias for transparentBackground" },
            keyColor: { type: "string", description: KEY_COLOR_DESC },
            quality: { type: "string", enum: ["standard", "high", "ultra_original"], description: "BEI quality" },
            images: { type: "array", items: { type: "string" }, description: "REFERENCE IMAGES GO HERE AND ONLY HERE. Array of absolute file paths (or data:image URIs), one per image; images[0] is the main subject. Never use another argument name or only mention the image in the prompt. Check 'References sent: N' in the result." },
            noReferences: { type: "boolean", description: "true only if the prompt mentions an image but none is meant to be sent. Default false." },
            target: { type: "string", enum: ["gemini", "chatgpt"] },
            accountSlot: { type: "number" },
            preferredEmail: { type: "string", description: "Route to this account email" },
            chatSessionMode: { type: "string", enum: ["same_chat", "temporary_chat", "new_chat"], description: "'same_chat' (default) continues the thread; 'new_chat' for a different subject or after a refusal/stale result. Compare the reported Chat ID between jobs." },
            projectId: { type: "string", description: "Short label for the project or subject, e.g. 'harpy-sniper'. Keep it the same while iterating on one subject; use a new one for unrelated work, which always starts a new chat. Default: the caller's project folder name." },
            dispatchMode: { type: "string", enum: ["single", "multi"] },
            mode: { type: "string", enum: ["image", "gif", "animate", "restyle", "design", "visualize"], description: "BEI generation mode (default 'image')" },
            depthAware: { type: "boolean", description: "3D spatial depth, scale, occlusion and ground-plane rules. Omit for auto-detect; true to force on; false to disable." },
            depthPlan: { type: "string", description: "Optional explicit foreground/midground/background layout hint (ignored with rawPrompt)." },
            timeoutSeconds: { type: "number", description: "BEI timeout (default 480)" }
          },
          required: ["prompt"]
        }
      },
      {
        name: "mythic_get_settings",
        description: "Shows the BEI bridge connection, extension version, active jobs, connected accounts and open AI tabs.",
        inputSchema: { type: "object", additionalProperties: false, properties: {}, required: [] },
      },
      {
        name: "mythic_list_art_styles",
        description: "Lists built-in and project custom art styles (ID, category, description, prompt snippet), optionally filtered.",
        inputSchema: {
          type: "object",
          additionalProperties: false,
          properties: {
            category: { type: "string", description: "Filter: 'Game Art', 'Anime/Manga', 'Digital Painting', 'Traditional', 'Abstract/UI', 'Retro', 'Other', 'Custom'" },
            query: { type: "string", description: "Keywords, e.g. 'feudal', 'pixel', 'dark'" }
          },
          required: []
        }
      },
      {
        name: "mythic_apply_art_style",
        description: "Sets the project's active art style in mythic_project.json (the caller's project) so later generations use it.",
        inputSchema: {
          type: "object",
          additionalProperties: false,
          properties: {
            styleId: { type: "string", description: "Style ID or name (see mythic_list_art_styles)" },
            customPromptSnippet: { type: "string", description: "Optional snippet that overrides the style's own" }
          },
          required: ["styleId"]
        }
      },
      {
        name: "mythic_create_art_style",
        description: "Saves a new custom art style to the project's mythic_project.json.",
        inputSchema: {
          type: "object",
          additionalProperties: false,
          properties: {
            id: { type: "string", description: "Unique ID, e.g. 'cyber_samurai'" },
            name: { type: "string", description: "Display name" },
            promptSnippet: { type: "string", description: "Style prompt snippet" },
            description: { type: "string", description: "Short description" },
            category: { type: "string", description: "Category (default 'Custom')" }
          },
          required: ["id", "name", "promptSnippet"]
        }
      },
      {
        name: "mythic_extract_props",
        description: "Breaks a character image into its props, garments, equipment and accessories via BEI (no API key). Returns structured JSON plus a generation-ready prompt per item.",
        inputSchema: {
          type: "object",
          additionalProperties: false,
          properties: {
            image: { type: "string", description: "Character image file path or data URI" },
            granularity: { type: "string", enum: ["minimal", "standard", "detailed"], description: "'minimal' 5-7 items, 'standard' 8-10 (default), 'detailed' 12-16" },
            mergeSymmetrical: { type: "boolean", description: "Merge pairs (boots, gauntlets) into one item. Default true" },
            includeHeadBody: { type: "boolean", description: "Also list face, hair and anatomy. Default false" },
            target: { type: "string", enum: ["gemini", "chatgpt"], description: "Default 'gemini'" },
            accountSlot: { type: "number", description: "Account slot (default 0)" },
            timeoutSeconds: { type: "number", description: "Default 180" }
          },
          required: ["image"]
        }
      },
      {
        name: "mythic_bei_chat",
        description: "Sends a text or image question to the user's Gemini or ChatGPT browser session via BEI (no API key) and returns the text answer.",
        inputSchema: {
          type: "object",
          additionalProperties: false,
          properties: {
            prompt: { type: "string", description: "The question or instruction" },
            images: { type: "array", items: { type: "string" }, description: "Images to look at: array of absolute file paths or data:image URIs. The argument name is exactly 'images'." },
            target: { type: "string", enum: ["gemini", "chatgpt"], description: "Default 'gemini'" },
            accountSlot: { type: "number", description: "Account slot (default 0)" },
            timeoutSeconds: { type: "number", description: "Default 120" }
          },
          required: ["prompt"]
        }
      },
      {
        name: "mythic_bei_editor_action",
        description: "Runs a Gemini web image-editor action via BEI (object isolation, brush edit, layer split, transparent cutout, HEX recolor). Slower (~35-90s) than mythic_bei_generate; use only for localized edits.",
        inputSchema: {
          type: "object",
          additionalProperties: false,
          properties: {
            action: { type: "string", enum: ["isolate_object", "brush_edit", "split_layers", "transparent_cutout", "recolor_hex"], description: "Editor action" },
            image: { type: "string", description: "Image file path or data URI (default: latest image in the active chat)" },
            prompt: { type: "string", description: "Edit instruction (HEX codes and font names are supported)" },
            coordinates: { type: "object", properties: { x: { type: "number" }, y: { type: "number" } }, description: "Normalized 0-1 tap point for isolate_object" },
            maskStrokes: {
              type: "array",
              description: "Brush strokes for brush_edit: each stroke is an array of normalized 0-1 points",
              items: { type: "array", items: { type: "object", properties: { x: { type: "number" }, y: { type: "number" } }, required: ["x", "y"] } }
            },
            hexColor: { type: "string", description: "HEX color for recolor_hex, e.g. '#00FFFF'" },
            target: { type: "string", enum: ["gemini"], description: "Only Gemini has the editor" },
            accountSlot: { type: "number", description: "Account slot (default 0)" },
            timeoutSeconds: { type: "number", description: "Default 180" }
          },
          required: ["action"]
        }
      },
      {
        name: "mythic_heal_cutout",
        description: "Turns a picture on a flat green, blue or magenta background into a clean transparent PNG: removes the background, takes the color fringe off the edge, repairs broken outlines, then scores the edge and draws a proof sheet. Run it on every image made with transparentBackground: true. Also repairs an existing cutout. Local (needs Python), a few seconds; the original is never changed.",
        inputSchema: {
          type: "object",
          additionalProperties: false,
          properties: {
            image: { type: "string", description: "Path of the image. Use the original with the colored background when it exists; it heals better than a finished cutout." },
            key: { type: "string", enum: HEAL_KEYS, description: "Background color. 'auto' (default) reads it from the picture. For an already transparent image: the color that was removed, or 'none' if unknown." },
            output: { type: "string", description: "Path of the new .png (default: <image>_cutout.png next to the original). Existing files are never overwritten." },
            height: { type: "number", description: "Final height in pixels (default: keep the size). Set the game size here instead of resizing later." },
            trim: { type: "boolean", description: "Crop empty space at the left, right and top" },
            line: { type: "number", minimum: 0, maximum: 1, description: "Smoothing along the outline (default 0.8). 0 for pixel art or rough brush edges." },
            band: { type: "number", minimum: 1, maximum: 8, description: "Depth in pixels where edge color is corrected (default 3). 4 for soft or compressed art, 2 if colored trim on the edge loses its color." },
            islands: { type: "number", minimum: 0, description: "Loose bits smaller than this many pixels are deleted (default 60). Lower it for small floating shards." }
          },
          required: ["image"]
        }
      }
    ],
  };
}
server.setRequestHandler(ListToolsRequestSchema, async () => getToolList());

/** Wrong names AI clients use for `images`. Mapped with a warning instead of being silently dropped. */
const IMAGE_ARG_ALIASES = [
  'referenceImages', 'reference_images', 'referenceImage', 'reference_image', 'references', 'reference',
  'refImages', 'ref_images', 'refs', 'imagePaths', 'image_paths', 'imageFiles', 'image_files', 'imageUrls',
  'attachments', 'attachedImages', 'inputImages', 'input_images', 'sourceImages', 'files', 'paths'
];
/** Old argument names still accepted: value moved to the new name, with a warning. */
const LEGACY_ARG_ALIASES: Record<string, string> = { styleSnippet: 'style' };

/** Checks one value against its JSON schema; returns a problem or ''. */
function schemaProblem(key: string, value: any, spec: any): string {
  if (!spec || value === undefined || value === null) return '';
  const t = spec.type;
  const kind = Array.isArray(value) ? 'array' : typeof value;
  if (t === 'number' && (kind !== 'number' || !Number.isFinite(value))) return `'${key}' must be a number, got ${kind} ${JSON.stringify(value)}`;
  if (t === 'string' && kind !== 'string') return `'${key}' must be a string, got ${kind}`;
  if (t === 'boolean' && kind !== 'boolean') return `'${key}' must be true or false, got ${kind} ${JSON.stringify(value)}`;
  if (t === 'array') {
    if (kind !== 'array') return `'${key}' must be an array, got ${kind}`;
    const it = spec.items?.type;
    if (it === 'string' && value.some((v: any) => typeof v !== 'string')) return `every entry of '${key}' must be a string`;
  }
  if (t === 'object' && (kind !== 'object')) return `'${key}' must be an object, got ${kind}`;
  if (Array.isArray(spec.enum) && !spec.enum.includes(value)) return `'${key}' must be one of ${spec.enum.map((e: any) => JSON.stringify(e)).join(', ')}, got ${JSON.stringify(value)}`;
  return '';
}

/**
 * Maps wrong reference-image argument names onto `images`, and rejects unknown arguments for the
 * generation tools. Before this, `referenceImages` was ignored and jobs went out with no reference.
 */
function normalizeToolArgs(name: string, args: any): string[] {
  const warnings: string[] = [];
  const tool = getToolList().tools.find((t: any) => t.name === name);
  const props: Record<string, any> = tool?.inputSchema?.properties || {};
  if ('images' in props) {
    const collected: string[] = [];
    const take = (v: any) => {
      if (typeof v === 'string' && v.trim()) collected.push(v.trim());
      else if (Array.isArray(v)) v.forEach(take);
      else if (v && typeof v === 'object' && typeof (v.path || v.file || v.url) === 'string') collected.push(String(v.path || v.file || v.url));
    };
    take(args.images);
    for (const alias of IMAGE_ARG_ALIASES) {
      if (alias in args && !(alias in props)) {
        take(args[alias]);
        warnings.push(`WARNING: '${alias}' is not an argument; its value was moved to 'images'. Use 'images' next time.`);
        delete args[alias];
      }
    }
    if (!('image' in props) && 'image' in args) {
      take(args.image);
      warnings.push(`WARNING: 'image' is not an argument of ${name}; its value was moved to 'images'. Use 'images' next time.`);
      delete args.image;
    }
    if (collected.length || args.images !== undefined) args.images = Array.from(new Set(collected));
  }
  if (!tool) return warnings;
  for (const [oldKey, newKey] of Object.entries(LEGACY_ARG_ALIASES)) {
    if (oldKey in args && !(oldKey in props) && newKey in props) {
      if (args[newKey] === undefined) args[newKey] = args[oldKey];
      warnings.push(`WARNING: '${oldKey}' is an old name; use '${newKey}'.`);
      delete args[oldKey];
    }
  }
  // Every tool is strict: unknown names, wrong types, invalid choices and missing required arguments
  // are errors, so a caller never guesses and nothing is silently ignored.
  const problems: string[] = [];
  const unknown = Object.keys(args).filter((k) => !(k in props));
  if (unknown.length) problems.push(`unknown argument(s): ${unknown.join(', ')}`);
  for (const req of (tool.inputSchema?.required || []) as string[]) {
    const v = args[req];
    if (v === undefined || v === null || (typeof v === 'string' && !v.trim())) problems.push(`'${req}' is required`);
  }
  for (const [k, v] of Object.entries(args)) {
    const p = schemaProblem(k, v, props[k]);
    if (p) problems.push(p);
  }
  if (problems.length) {
    const valid = Object.entries(props).map(([k, spec]: [string, any]) =>
      `${k}${(tool.inputSchema?.required || []).includes(k) ? ' (required)' : ''}: ${Array.isArray(spec?.enum) ? spec.enum.map((e: any) => JSON.stringify(e)).join('|') : spec?.type === 'array' ? `${spec.items?.type || 'any'}[]` : spec?.type || 'any'}`
    ).join('; ');
    throw new Error(`Invalid arguments for ${name}: ${problems.join('; ')}. Nothing was sent. Valid arguments: ${valid || 'none'}.${'images' in props ? " Reference images go in 'images' (array of file paths)." : ''} Call mythic_help for the manual.`);
  }
  return warnings;
}

function withWarnings(result: any, warnings: string[]) {
  if (!warnings.length || !result?.content?.[0] || typeof result.content[0].text !== 'string') return result;
  result.content[0].text = `${warnings.join('\n')}\n\n${result.content[0].text}`;
  return result;
}

/** A prompt that talks about an attached/reference image while `images` is empty would waste a generation. */
const REFERENCE_MENTION = /\b(attached|attachment|reference(?:d)? (?:image|picture|photo|sheet|art)|ref(?:erence)? image|uploaded (?:image|picture|photo)|provided (?:image|picture|photo)|this (?:image|picture|photo|character)|the (?:image|picture|photo) (?:above|below|provided|attached)|image\s*[#]?\d)\b|\.(?:png|jpe?g|webp|gif)\b/i;

function assertReferencesPresent(args: any) {
  if (args.noReferences === true) return;
  const images = Array.isArray(args.images) ? args.images : [];
  if (images.length) return;
  const prompt = typeof args.prompt === 'string' ? args.prompt : '';
  const m = prompt.match(REFERENCE_MENTION);
  if (m) {
    throw new Error(`The prompt mentions a reference ("${m[0]}") but 'images' is empty, so Gemini would get no image. Nothing was sent. Pass the file paths in 'images', or set noReferences: true if no image is meant.`);
  }
}

const TOOL_ALIASES: Record<string, string> = {
  launch_web_ui: "mythic_launch_server",
  batch_studio_generate: "mythic_batch_generate",
};

const CHIBI_BY_RATIO: Record<string, string> = { "1:1": "micro_2h", "1:2": "chibi_3h", "1:4": "deformed_4h" };

const BIOLOGICAL_ERASER_LINE = `\nBIOLOGICAL ERASER: no body at all. No face, eyes, skin, hair, hands or neck; render the equipment or clothing as a hollow ghost asset.\n`;

const fileSizeLabel = (filePath: string): string => {
  try { return `${(fs.statSync(filePath).size / (1024 * 1024)).toFixed(2)} MB`; } catch { return 'unknown size'; }
};

/** Builds the prompt sent by mythic_bei_generate / mythic_smart_generate. */
function buildGenerationPrompt(args: any): { prompt: string; wantTransparent: boolean; genMode: string } {
  const wantTransparent = Boolean(args.transparentBackground || args.cleanBackground);
  const genMode: string = args.mode || 'image';
  const key = chooseKeyColor(args, args.prompt);
  if (args.rawPrompt) return { prompt: wantTransparent ? keyColors.applyToPrompt(args.prompt, key.hex) : args.prompt, wantTransparent, genMode };

  const activeContext = getActiveGameContext();
  const effectiveStyle = resolveProjectArtStyle(args.style);
  const bgConfig: BackgroundConfig = wantTransparent
    ? { mode: 'transparent', color: '#FFFFFF', keyColor: key.hex, allowTransparency: true } as any
    : defaultBgConfig;

  const MODE_PREFIX: Record<string, string> = {
    gif: 'Create an animated GIF: ',
    animate: 'Animate this image as a short looping GIF: ',
    restyle: 'Restyle this image: ',
    design: 'Create a design: ',
    visualize: 'Visualize: '
  };
  let prompt: string = args.prompt;
  if (genMode !== 'image') {
    // Mode requests go to Gemini nearly verbatim: the illustration scaffolding would turn them back into a still image.
    prompt = (MODE_PREFIX[genMode] || '') + args.prompt;
    if (effectiveStyle) prompt += `\nStyle: ${effectiveStyle.replace(/^,\s*/, '')}`;
  } else if (!args.prompt.includes("SUBJECT:")) {
    prompt = buildIllustrationPrompt(
      args.prompt, activeContext, effectiveStyle, bgConfig, [],
      undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined,
      args.depthAware, args.depthPlan
    ).textPrompt;
  } else if (effectiveStyle && !args.prompt.includes("STYLE:")) {
    prompt += `\nSTYLE: ${effectiveStyle.replace(/^,\s*/, '')}\n`;
  }
  if (wantTransparent && args.prompt.includes("SUBJECT:")) {
    prompt += `\nBACKGROUND: isolate the subject on a perfectly flat solid ${keyColors.describe(key.hex)} background, no shadows, gradients or scenery.\n`;
  }
  return { prompt, wantTransparent, genMode };
}

/** One BEI dispatch for mythic_bei_generate and every BEI route of mythic_smart_generate. */
async function runBEIGeneration(args: any, prompt: string, wantTransparent: boolean, genMode: string) {
  const projectConfig: any = getProjectConfig();
  const beiRes = await generateWithBEI({
    prompt,
    aspectRatio: validateAspectRatio(args.aspectRatio),
    target: args.target || 'gemini',
    accountSlot: args.accountSlot !== undefined ? args.accountSlot : projectConfig.preferredSlot,
    preferredEmail: args.preferredEmail || projectConfig.preferredEmail,
    slotIsDefault: args.accountSlot === undefined,
    emailIsDefault: !args.preferredEmail,
    images: args.images || [],
    quality: args.quality || 'ultra_original',
    dispatchMode: args.dispatchMode || 'single',
    chatSessionMode: args.chatSessionMode || 'same_chat',
    resolution: typeof args.resolution === 'string' ? args.resolution : undefined,
    format: typeof args.format === 'string' ? args.format : undefined,
    projectId: typeof args.projectId === 'string' && args.projectId.trim() ? args.projectId.trim().slice(0, 100) : undefined,
    mode: genMode as any,
    timeoutSeconds: args.timeoutSeconds || 480,
    // Only explicit cutout requests get the extension's Character Cutout directive.
    cutout: wantTransparent,
    keyColor: wantTransparent ? { keyColor: args.keyColor, text: args.prompt } : undefined
  });
  const formattedPath = beiRes.filePath.replace(/\\/g, '/');
  const fileName = path.basename(beiRes.filePath);
  const meta = beiRes.metadata || {};
  // The extension's choice counts: it has seen the reference images.
  const key: KeyColorChoice | null = wantTransparent && genMode !== 'gif' && genMode !== 'animate' ? (meta.keyColor?.hex ? meta.keyColor : chooseKeyColor(args, args.prompt)) : null;
  const lines = [
    key?.warning ? `WARNING: ${key.warning}` : '',
    `IMAGE GENERATED SUCCESSFULLY VIA BEI!`,
    `Image saved to: ${beiRes.filePath} (${fileSizeLabel(beiRes.filePath)})`,
    `Job ID: ${beiRes.jobId}`,
    `Mode: ${genMode}`,
    meta.chatName ? `Active Chat: ${meta.chatName}` : '',
    meta.referencesSent !== undefined ? `References sent: ${meta.referencesSent}${meta.referencesReused ? ` (reused from the last job of this project: ${meta.referencesReused.join(', ')})` : ''}` : '',
    meta.chatId ? `Chat ID: ${meta.chatId}` : '',
    meta.email ? `Account: ${meta.email}${meta.tier ? ` (${meta.tier})` : ''}` : '',
    `Quality: ${args.quality || 'ultra_original'}`,
    `Aspect Ratio: ${validateAspectRatio(args.aspectRatio)}`,
    key ? `Key color: ${keyColors.describe(key.hex)}, because: ${key.reason}. The background is still in the file.${/^(GREEN|BLUE|MAGENTA) /.test(keyColors.describe(key.hex)) ? ' Next step: call mythic_heal_cutout with this image to get the transparent PNG.' : ' Automatic removal (mythic_heal_cutout) only handles green, blue and magenta.'}` : '',
    '',
    `Please embed this image for the user, AND provide a clickable markdown link [${fileName}](file:///${formattedPath}) so they can easily open it!`
  ];
  return { content: [{ type: "text", text: lines.filter((l, i) => l !== '' || i === lines.length - 2).join('\n') }] };
}

server.setRequestHandler(CallToolRequestSchema, async (request) => {
  try {
    const args = (request.params.arguments || {}) as any;
    const name = TOOL_ALIASES[request.params.name] || request.params.name;
    const argWarnings = normalizeToolArgs(name, args);

    if (name === "mythic_help") {
      return { content: [{ type: "text", text: MCP_MANUAL }] };
    }

    // ---------------- prepare_* : prompt text only ----------------
    if (name.startsWith("prepare_")) {
      if (name !== "prepare_extract_clothes_prompt" && name !== "prepare_card_suggestions_prompt" && (typeof args.prompt !== 'string' || !args.prompt.trim())) {
        throw new Error("'prompt' is required.");
      }
      const activeContext = getActiveGameContext();
      const style = () => resolveProjectArtStyle(args.style || args.styleSnippet);
      let result = "";
      let aspectRatio = "1:1";
      let note = "";

      if (name === "prepare_illustration_prompt") {
        const bgConfig = toolBgConfig(args, args.prompt, args.backgroundColor);
        const mappedChibiProportion: any = args.chibiMode ? (CHIBI_BY_RATIO[args.chibiRatio] || "chibi_3h") : undefined;
        const characterTool: any = args.characterPose ? { enabled: true, poseDescription: args.characterPose, lookTarget: null } : undefined;
        let promptToBuild: string = args.prompt;
        if (args.expression) promptToBuild += ` with a ${args.expression} facial expression`;
        if (typeof args.lookTarget === "string" && args.lookTarget.trim()) promptToBuild += `, looking ${args.lookTarget.trim()}`;
        result = buildIllustrationPrompt(
          promptToBuild, activeContext, style(), bgConfig, [], undefined, undefined, mappedChibiProportion, undefined, args.viewpoint, args.noCharacters, args.framing as any, characterTool, args.depthAware, args.depthPlan
        ).textPrompt;
        if (args.biologicalEraser) result += BIOLOGICAL_ERASER_LINE;
        aspectRatio = validateAspectRatio(args.aspectRatio);
        note = cutoutNote(args, bgConfig);
      }
      else if (name === "prepare_ui_reimagine_prompt") {
        result = buildUIReimaginePrompt(args.prompt, activeContext, style(), Boolean(args.changeBackground), args.uiMood, undefined, undefined, args.uiArchetype, args.uiMaterial, Boolean(args.lockPositions));
        aspectRatio = validateAspectRatio(args.aspectRatio || "16:9");
        note = "Pass the UI screenshot in images.";
      }
      else if (name === "prepare_clothes_prompt") {
        const clothesParams = {
          renderMode: args.renderMode === "asset" ? "asset" : "model",
          layout: args.layout === "spread" ? "spread" : "assembled",
          lockPose: args.lockPose ?? true,
          framing: args.framing || "full_shot"
        } as any;
        const bgConfig = toolBgConfig(args, args.prompt);
        note = cutoutNote(args, bgConfig);
        result = buildClothesPrompt(args.prompt, activeContext, style(), bgConfig, [], undefined, clothesParams).textPrompt;
        aspectRatio = validateAspectRatio(args.aspectRatio);
      }
      else if (name === "prepare_map_grid_prompt") {
        const clamp = (n: any, d: number) => Math.min(64, Math.max(1, Math.round(Number(n) || d)));
        const mapConfig: MapGridConfig = {
          enabled: true, viewMode: args.viewMode === 'top-down' ? 'top-down' : 'isometric', preset: 'custom',
          gridWidth: clamp(args.gridWidth, 10), gridHeight: clamp(args.gridHeight, 10), cellSize: 64, primaryColor: args.primaryColor || '#4CAF50',
          accentColor: '#388E3C', shadowIntensity: 50, lightDirection: 'top-left', detailDensity: 'medium', decorationLevel: 'medium', transparentBackground: true
        } as any;
        result = buildMapGridPrompt(args.prompt, activeContext, style(), mapConfig);
        aspectRatio = validateAspectRatio(args.aspectRatio || "16:9");
      }
      else if (name === "prepare_pose_studio_prompt") {
        const joints = Array.isArray(args.joints)
          ? args.joints.filter((j: any) => j && typeof j.name === 'string' && isFinite(j.x) && isFinite(j.y))
              .map((j: any) => ({ name: j.name, x: Math.min(100, Math.max(0, Number(j.x))), y: Math.min(100, Math.max(0, Number(j.y))) }))
          : [];
        const bgConfig = toolBgConfig(args, args.prompt);
        note = cutoutNote(args, bgConfig);
        result = buildPoseStudioPrompt(args.prompt, activeContext, style(), bgConfig, [], { joints } as PoseData).textPrompt;
        aspectRatio = validateAspectRatio(args.aspectRatio);
      }
      else if (name === "prepare_frame_prompt") {
        if (!Array.isArray(args.elements)) throw new Error("'elements' must be an array of strings.");
        result = buildFramePrompt(args.prompt, activeContext, style(), args.elements);
        aspectRatio = validateAspectRatio(args.aspectRatio || "2:3");
      }
      else if (name === "prepare_background_asset_prompt") {
        result = buildBackgroundAssetPrompt(args.prompt, activeContext, style(), (args.patternType || 'scene') as any);
        aspectRatio = validateAspectRatio(args.aspectRatio || "16:9");
      }
      else if (name === "prepare_extract_clothes_prompt") {
        const bg = toolBgConfig(args, '', args.backgroundColor);
        result = buildExtractClothesPrompt(activeContext, bg);
        note = `Pass the character image in images. ${cutoutNote(args, bg)}`.trim();
      }
      else if (name === "prepare_sprite_sheet_prompts") {
        const frameCount = Math.round(Number(args.frameCount));
        if (!(frameCount >= 1 && frameCount <= 32)) throw new Error("'frameCount' must be between 1 and 32.");
        return { content: [{ type: "text", text: formatTextInstruction(buildSpriteSheetPromptsPrompt(args.prompt, frameCount, activeContext)) }] };
      }
      else if (name === "prepare_card_suggestions_prompt") {
        if (typeof args.artPrompt !== 'string' || !args.artPrompt.trim()) throw new Error("'artPrompt' is required.");
        return { content: [{ type: "text", text: formatTextInstruction(buildCardSuggestionsPrompt(args.artPrompt, args.currentName || "New Card")) }] };
      }
      else {
        throw new Error(`Unknown tool: ${request.params.name}`);
      }
      return { content: [{ type: "text", text: formatPreparedImagePrompt(result, aspectRatio, note) }] };
    }

    if (name === "mythic_batch_generate") {
      const subjects: string[] = Array.isArray(args.subjects) ? args.subjects.filter((x: any) => typeof x === 'string' && x.trim()) : [];
      const variations: string[] = Array.isArray(args.variations) ? args.variations.filter((x: any) => typeof x === 'string' && x.trim()) : [];
      if (subjects.length === 0 || variations.length === 0) throw new Error("'subjects' and 'variations' must be non-empty string arrays.");
      if (subjects.length * variations.length > 20) throw new Error(`That is ${subjects.length * variations.length} images; the limit is 20 per call.`);
      const ratio = validateAspectRatio(args.aspectRatio);

      const outDir = path.join(mythicRoot(), "outputs", "batch");
      if (!fs.existsSync(outDir)) fs.mkdirSync(outDir, { recursive: true });

      const [rw, rh] = ratio.split(':').map(Number);
      const width = rw >= rh ? 1024 : Math.round(1024 * rw / rh);
      const height = rh >= rw ? 1024 : Math.round(1024 * rh / rw);
      const activeContext = getActiveGameContext();
      const effectiveStyle = resolveProjectArtStyle(args.style);

      let resultsLog = `BATCH GENERATION (pollinations.ai) COMPLETE\n\n`;
      for (const subject of subjects) {
        const bgConfig = toolBgConfig(args, subject, args.backgroundColor);
        for (const variation of variations) {
          const v = variation.toLowerCase().trim().replace(/[\s-]+/g, '_');
          const isChibi = v === "chibi";
          const legacy: Record<string, string> = { full_body: 'full_shot', waist_up: 'medium_shot', bust: 'bust_shot', head_only: 'close_up' };
          const framing: any = isChibi ? undefined : (legacy[v] || (FRAMINGS.includes(v) ? v : undefined));
          const chibiProportion: any = isChibi ? (CHIBI_BY_RATIO[args.chibiRatio] || "chibi_3h") : undefined;

          const promptStr = buildIllustrationPrompt(
            subject, activeContext, effectiveStyle, bgConfig, [], undefined, undefined, chibiProportion, undefined, undefined, false, framing,
            framing ? { enabled: true } as any : undefined
          ).textPrompt;
          const url = `https://image.pollinations.ai/prompt/${encodeURIComponent(promptStr)}?width=${width}&height=${height}&nologo=true&enhance=false`;

          const cleanSubject = subject.replace(/[^a-z0-9]/gi, '_').substring(0, 20);
          try {
            const response = await fetch(url, { signal: AbortSignal.timeout(120000) });
            const contentType = response.headers.get('content-type') || '';
            if (!response.ok || !contentType.startsWith('image/')) {
              throw new Error(`HTTP ${response.status}${contentType ? ` (${contentType})` : ''}`);
            }
            const ext = contentType.includes('png') ? 'png' : contentType.includes('webp') ? 'webp' : 'jpg';
            const filePath = path.join(outDir, `batch_${cleanSubject}_${v}_${Date.now()}.${ext}`);
            fs.writeFileSync(filePath, Buffer.from(await response.arrayBuffer()));
            resultsLog += `[SUCCESS] ${subject} (${variation}) -> [${path.basename(filePath)}](file:///${filePath.replace(/\\/g, '/')})\n`;
          } catch (e: any) {
            resultsLog += `[FAILED] ${subject} (${variation}) -> ${e.message}\n`;
          }
        }
      }
      return { content: [{ type: "text", text: resultsLog }] };
    }
    else if (name === "mythic_status") {
      const status = await checkMythicStatus();
      const accountsList = status.accounts && status.accounts.length > 0
        ? status.accounts.map(a => `• Slot ${a.slot}: ${a.email || 'Google Account'}${a.signedOut ? ' - SIGNED OUT (skipped; ask the user to log in again)' : ''}`).join('\n')
        : '• No accounts discovered yet in Chrome';
      const tabsList = status.tabs && status.tabs.length > 0
        ? status.tabs.map(t => `• Tab #${t.tabId} (${t.target}): ${t.title || t.url} [${t.email || 'Active'}]`).join('\n')
        : '• No active Gemini/ChatGPT tabs open in Chrome';
      const webLine = status.webServerReachable
        ? `ONLINE (${status.serverUrl})`
        : status.bridgeRunning
          ? `NOT ANSWERING on ${status.serverUrl} (the bridge is up, so generation still works)`
          : `OFFLINE (use 'mythic_launch_server')`;

      const responseText =
        `MYTHICFRAME ENGINE STATUS (v${MCP_VERSION})\n\n` +
        `Web Server: ${webLine}\n` +
        `BEI Extension Bridge: ${status.bridgeRunning ? `ONLINE (Port ${status.bridgePort})` : `OFFLINE`}\n` +
        `BEI Extension Client: ${status.beiConnected ? `CONNECTED` : `NOT CONNECTED (open Chrome with the extension)`}\n` +
        `Gemini API Key: ${status.hasGeminiApiKey ? `CONFIGURED` : `NOT CONFIGURED (optional with BEI)`}\n` +
        `Available Generation Engines: ${status.availableEngines.join(', ') || 'none'}\n\n` +
        `Discovered Accounts:\n${accountsList}\n\n` +
        `Discovered Tabs:\n${tabsList}\n\n` +
        `Internet: ${status.network && status.network.online === false ? `UNREACHABLE - ask the user to fix their connection` : `OK`}\n` +
        (status.recurringIssues && status.recurringIssues.length ? `\nRecurring issues (24h) - propose a fix to the user:\n${status.recurringIssues.map(i => `- ${i}`).join('\n')}\n\n` : '') +
        `Summary: ${status.summary}`;

      return { content: [{ type: "text", text: responseText }] };
    }
    else if (name === "mythic_launch_server") {
      const res = await launchMythicServer();
      return { content: [{ type: "text", text: res.message }], isError: !res.success };
    }
    else if (name === "mythic_restart_server") {
      const res = await controlMythicServer(args.action === 'stop' ? 'stop' : 'restart', args.allResultsBugged === true, typeof args.reason === 'string' ? args.reason : '');
      return { content: [{ type: "text", text: res.message }], isError: !res.success };
    }
    else if (name === "mythic_open_tab") {
      const res = await openBEITab(args.target || 'gemini', args.accountSlot ?? 0);
      return { content: [{ type: "text", text: res.message }], isError: !res.success };
    }
    else if (name === "mythic_scan_accounts") {
      const res = await scanBEIAccounts();
      return { content: [{ type: "text", text: res.message }], isError: !res.success };
    }
    else if (name === "mythic_set_active_tab") {
      const res = await setActiveBEITab(args.target || 'gemini', args.accountSlot ?? 0);
      return { content: [{ type: "text", text: res.message }], isError: !res.success };
    }
    else if (name === "mythic_switch_and_verify_tab") {
      const target = args.target || 'gemini';
      const slot = args.accountSlot ?? 0;
      const res = await switchAndVerifyBEITab(target, slot, args.tabId, Boolean(args.bringTabToFront));
      if (!res.success) {
        return { content: [{ type: "text", text: `Tab verification failed: ${res.message}` }], isError: true };
      }
      const data = res.data || {};
      let imgSection = '';
      if (data.hasImage && data.image) {
        const harvested = data.image;
        const imgPayload = harvested.base64 || harvested.highResUrl || harvested.src;
        if (imgPayload) {
          const saved = await saveLibraryAssetToFile(imgPayload, 'harvested_tab');
          if (saved) {
            const formattedPath = saved.filePath.replace(/\\/g, '/');
            const fileName = path.basename(saved.filePath);
            imgSection = `\n\nHARVESTED IMAGE SAVED TO DISK:\n- File: ${saved.filePath} (${saved.sizeMB})\n- Link: [${fileName}](file:///${formattedPath})\n`;
          }
        }
      }
      return {
        content: [{
          type: "text",
          text: `TAB SWITCHED & VERIFIED:\n- Target: ${data.target || target} (Slot ${slot})\n- Tab ID: ${data.tabId}\n- Title: ${data.title || 'N/A'}\n- URL: ${data.url || 'N/A'}\n- Is Generating: ${data.isGenerating ? 'YES (In Progress)' : 'NO'}\n- Has Rendered Image: ${data.hasImage ? 'YES' : 'NO'}${imgSection}`
        }]
      };
    }
    else if (name === "mythic_fetch_library_assets") {
      const target = args.target || 'gemini';
      const slot = args.accountSlot ?? 0;
      const limit = Math.min(50, Math.max(1, Math.round(Number(args.limit) || 5)));
      const res = await fetchBEILibraryAssets(target, slot, Math.max(limit, 10));
      if (!res.success) {
        return { content: [{ type: "text", text: `Failed to fetch library assets: ${res.message}` }], isError: true };
      }

      let assets = res.assets || [];
      if (args.searchQuery) {
        const q = String(args.searchQuery).toLowerCase();
        assets = assets.filter((a: any) => (a.alt || '').toLowerCase().includes(q) || (a.src || '').toLowerCase().includes(q));
      }
      assets = assets.slice(0, limit);

      if (assets.length === 0) {
        return { content: [{ type: "text", text: `No matching image assets found in Google Gemini Library (Slot ${slot}${args.searchQuery ? `, query: "${args.searchQuery}"` : ''}).` }] };
      }

      let downloadSection = '';
      if (args.downloadLatest && assets.length > 0) {
        const topAsset = assets[0];
        const topUrl = topAsset.highResUrl || topAsset.src;
        const saved = await saveLibraryAssetToFile(topUrl, 'library_export');
        if (saved) {
          const formattedPath = saved.filePath.replace(/\\/g, '/');
          const fileName = path.basename(saved.filePath);
          downloadSection = `DOWNLOADED TO DISK:\n- Local file: ${saved.filePath} (${saved.sizeMB})\n- Markdown link: [${fileName}](file:///${formattedPath})\n\n`;
        }
      }

      let text = `Found ${assets.length} assets in Google Gemini Library (Slot ${slot}):\n\n${downloadSection}`;
      assets.forEach((a: any, idx: number) => {
        text += `${idx + 1}. High-Res URL: ${a.highResUrl || a.src}\n   Alt: ${a.alt || 'Generated image'}\n\n`;
      });
      return { content: [{ type: "text", text }] };
    }
    else if (name === "mythic_bei_generate") {
      if (typeof args.prompt !== 'string' || !args.prompt.trim()) throw new Error("'prompt' is required.");
      assertReferencesPresent(args);
      const { prompt, wantTransparent, genMode } = buildGenerationPrompt(args);
      return withWarnings(await runBEIGeneration(args, prompt, wantTransparent, genMode), argWarnings);
    }
    else if (name === "mythic_smart_generate") {
      if (typeof args.prompt !== 'string' || !args.prompt.trim()) throw new Error("'prompt' is required.");
      const engineChoice = args.engine || 'auto';
      const { prompt, wantTransparent, genMode } = buildGenerationPrompt(args);
      validateAspectRatio(args.aspectRatio);

      if (engineChoice === 'prompt-only') {
        return { content: [{ type: "text", text: formatPreparedImagePrompt(prompt, validateAspectRatio(args.aspectRatio)) }] };
      }
      assertReferencesPresent(args);
      const hasRefs = Array.isArray(args.images) && args.images.length > 0;
      if (engineChoice === 'gemini-api' && hasRefs) {
        throw new Error("engine 'gemini-api' cannot send reference images, so they would be dropped. Nothing was sent. Use engine 'bei' or 'auto' with a Gemini tab open.");
      }
      if (engineChoice === 'bei') {
        return withWarnings(await runBEIGeneration(args, prompt, wantTransparent, genMode), argWarnings);
      }
      if (engineChoice === 'gemini-api') {
        return { content: [{ type: "text", text: await executeImageGeneration(prompt, validateAspectRatio(args.aspectRatio), 'mythic_smart', args.geminiApiKey) }] };
      }

      // auto: BEI when a session is connected, else the API key
      const status = await checkMythicStatus();
      if (status.beiConnected && status.tabs.some(t => t.target === 'gemini' || t.target === 'chatgpt')) {
        return withWarnings(await runBEIGeneration(args, prompt, wantTransparent, genMode), argWarnings);
      }
      if (hasRefs) {
        throw new Error("No BEI browser session is connected, and the API route cannot send reference images. Nothing was sent. Run mythic_status / mythic_launch_server and open a Gemini tab, then call again.");
      }
      if (args.geminiApiKey || status.hasGeminiApiKey) {
        return { content: [{ type: "text", text: await executeImageGeneration(prompt, validateAspectRatio(args.aspectRatio), 'mythic_smart', args.geminiApiKey) }] };
      }
      return {
        content: [{
          type: "text",
          text: `CANNOT GENERATE: NO ENGINE READY\n\n` +
                `Status summary:\n${status.summary}\n\n` +
                `Options to proceed:\n` +
                `1. Zero-Key BEI Route: Run 'mythic_launch_server', then open Chrome and log in at gemini.google.com.\n` +
                `2. Gemini API Route: Provide 'geminiApiKey' or set GEMINI_API_KEY in .env.local.\n` +
                `3. Prompt-only: Pass engine: 'prompt-only' to view the assembled prompt.`
        }],
        isError: true
      };
    }
    else if (name === "mythic_get_settings") {
      const settings = await getMythicSettings();
      if (!settings.success) {
        return { content: [{ type: "text", text: `Could not read MythicFrame settings: ${settings.error}\nIs the server running? Try mythic_status or mythic_launch_server.` }], isError: true };
      }
      let text = `MYTHICFRAME ACTIVE SETTINGS (v${MCP_VERSION})\n\n`;
      text += `• Bridge Status: ${settings.connected ? 'CONNECTED' : 'DISCONNECTED'} (Port ${settings.bridgePort})\n`;
      text += `• Studio Web UI: http://localhost:${settings.webPort}\n`;
      text += `• Extension Version: ${settings.extensionVersion ? `v${settings.extensionVersion}` : 'not reported'}\n`;
      text += `• Active Jobs Count: ${settings.activeJobsCount}\n\n`;
      text += `Connected Accounts (${settings.accounts?.length || 0}):\n`;
      (settings.accounts || []).forEach((acc: any) => {
        text += `  - Slot ${acc.slot}: ${acc.email} (${acc.tier || 'tier unknown'})${acc.signedOut ? ' - SIGNED OUT, skipped' : ''}\n`;
      });
      text += `\nConnected Browser Tabs (${settings.tabs?.length || 0}):\n`;
      (settings.tabs || []).forEach((tab: any) => {
        text += `  - [${tab.target}] Tab #${tab.tabId} (Slot ${tab.accountSlot ?? 0}) - ${tab.email || 'pending'}\n`;
      });
      return { content: [{ type: "text", text }] };
    }
    else if (name === "mythic_bei_editor_action") {
      try {
        const res = await executeBeiEditorAction({
          action: args.action,
          prompt: args.prompt || "",
          images: args.image ? [args.image] : [],
          coordinates: args.coordinates,
          maskStrokes: args.maskStrokes || [],
          hexColor: args.hexColor || "",
          target: 'gemini',
          accountSlot: args.accountSlot ?? 0,
          timeoutSeconds: args.timeoutSeconds || 180
        });
        return {
          content: [{
            type: "text",
            text: `Gemini Editor Action (${args.action}) completed!\nSaved File: ${res.filePath}\nJob ID: ${res.jobId}\nElapsed: ${res.metadata?.elapsedMs ? Math.round(res.metadata.elapsedMs / 1000) + 's' : 'N/A'}`
          }]
        };
      } catch (err: any) {
        return {
          content: [{ type: "text", text: `Gemini Editor Action failed: ${err.message}` }],
          isError: true
        };
      }
    }
    else if (name === "mythic_heal_cutout") {
      return { content: [{ type: "text", text: await healCutout(mythicRoot(), args) }] };
    }
    else if (name === "mythic_bei_chat") {
      const prompt = args.prompt;
      const images = args.images || [];
      const target = args.target || 'gemini';
      const slot = args.accountSlot ?? 0;
      const timeout = args.timeoutSeconds || 120;

      const res = await queryBEIText({
        prompt,
        images,
        target,
        accountSlot: slot,
        timeoutSeconds: timeout
      });

      return {
        content: [{
          type: "text",
          text: `BEI CHAT RESPONSE (Target: ${target}, Slot ${slot}):\n\n${res.text}`
        }]
      };
    }
    else if (name === "mythic_extract_props") {
      const imagePath = args.image;
      if (!imagePath) {
        return {
          content: [{ type: "text", text: "Error: 'image' path or base64 data URI is required." }],
          isError: true
        };
      }

      const granularity = args.granularity || 'standard';
      const mergeSymmetrical = args.mergeSymmetrical ?? true;
      const includeHeadBody = Boolean(args.includeHeadBody);
      const target = args.target || 'gemini';
      const slot = args.accountSlot ?? 0;
      const timeout = args.timeoutSeconds || 180;

      const extractionPrompt = buildPropsExtractionPrompt(granularity, mergeSymmetrical, includeHeadBody);

      const res = await queryBEIText({
        prompt: extractionPrompt,
        images: [imagePath],
        target,
        accountSlot: slot,
        timeoutSeconds: timeout
      });

      return {
        content: [{
          type: "text",
          text: `PROPS EXTRACTION COMPLETED VIA BEI (Mode: ${granularity}, Merge: ${mergeSymmetrical}):\n\n${res.text}`
        }]
      };
    }
    else if (name === "mythic_list_art_styles") {
      let styles: any[] = [...ART_STYLES];
      const custom = readProjectFile(projectFilePath()).customStyles;
      if (Array.isArray(custom)) styles = [...styles, ...custom];
      if (args.category) {
        styles = styles.filter(s => s.category?.toLowerCase() === String(args.category).toLowerCase());
      }
      if (args.query) {
        const q = String(args.query).toLowerCase().trim();
        styles = styles.filter(s =>
          s.id.toLowerCase().includes(q) ||
          s.name.toLowerCase().includes(q) ||
          (s.description || '').toLowerCase().includes(q) ||
          (s.promptSnippet || '').toLowerCase().includes(q) ||
          (s.category || '').toLowerCase().includes(q)
        );
      }
      let output = `MYTHICFRAME ART STYLE LIBRARY (${styles.length} styles${args.query ? ` matching "${args.query}"` : ''}):\n\n`;
      styles.forEach(s => {
        output += `• ID: '${s.id}' - ${s.name} [${s.category || 'General'}]\n  Description: ${s.description || ''}\n  Snippet: "${s.promptSnippet}"\n\n`;
      });
      return { content: [{ type: "text", text: output }] };
    }
    else if (name === "mythic_apply_art_style") {
      const projectFile = projectFilePath();
      const projectData = readProjectFile(projectFile);
      const needle = String(args.styleId || "").toLowerCase().replace(/\s+(art\s+)?style$/, '').trim();
      const pool: any[] = [...(Array.isArray(projectData.customStyles) ? projectData.customStyles : []), ...ART_STYLES];
      const targetStyle =
        pool.find(s => s.id === args.styleId) ||
        pool.find(s => s.id.toLowerCase() === needle || s.name.toLowerCase() === needle) ||
        pool.find(s => s.id.toLowerCase().includes(needle) || s.name.toLowerCase().includes(needle));
      if (!targetStyle && !args.customPromptSnippet) {
        return {
          content: [{ type: "text", text: `Style '${args.styleId}' not found. Use 'mythic_list_art_styles' to see valid styles.` }],
          isError: true
        };
      }
      const styleName = targetStyle ? targetStyle.name : args.styleId;
      projectData.activeArtStyle = {
        id: targetStyle ? targetStyle.id : args.styleId,
        name: styleName,
        promptSnippet: args.customPromptSnippet || targetStyle.promptSnippet
      };
      fs.writeFileSync(projectFile, JSON.stringify(projectData, null, 2), "utf8");
      return {
        content: [{ type: "text", text: `Active art style set to '${styleName}' (ID: ${projectData.activeArtStyle.id}) in ${projectFile}.` }]
      };
    }
    else if (name === "mythic_create_art_style") {
      if (!args.id || !args.name || !args.promptSnippet) throw new Error("'id', 'name' and 'promptSnippet' are required.");
      const projectFile = projectFilePath();
      const projectData = readProjectFile(projectFile);
      if (!Array.isArray(projectData.customStyles)) projectData.customStyles = [];
      projectData.customStyles = projectData.customStyles.filter((s: any) => s.id !== args.id);
      projectData.customStyles.push({
        id: args.id,
        name: args.name,
        promptSnippet: args.promptSnippet,
        description: args.description || "",
        category: args.category || "Custom"
      });
      fs.writeFileSync(projectFile, JSON.stringify(projectData, null, 2), "utf8");
      return {
        content: [{ type: "text", text: `Custom art style '${args.name}' (ID: ${args.id}) saved to ${projectFile}. Activate it with 'mythic_apply_art_style'.` }]
      };
    }
    else {
      throw new Error(`Unknown tool: ${request.params.name}`);
    }
  } catch (error: any) {
    return {
      content: [{ type: "text", text: `${request.params.name} failed: ${error.message}` }],
      isError: true,
    };
  }
});

async function run() {
  const transport = new StdioServerTransport();
  await server.connect(transport);
  console.error("Mythic Advanced MCP server running on stdio");
}

run().catch((error) => {
  console.error(error);
  process.exit(1);
});
