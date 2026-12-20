// src/mcp/index.ts
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import {
  CallToolRequestSchema,
  ListToolsRequestSchema
} from "@modelcontextprotocol/sdk/types.js";

// src/constants/backgrounds.ts
var DEFAULT_BACKGROUND_CONFIG = {
  mode: "auto",
  color: "#ffffff",
  allowTransparency: false,
  promptFragment: "",
  patternType: "abstract",
  removeHoles: true,
  healingPower: 100,
  keyColor: "#ffffff",
  // Neo Defaults
  tolBg: 60,
  tolEdge: 75,
  softRadius: 3,
  decontamStrength: 85,
  preserveTrueMagenta: false,
  fxMode: false,
  // Neo v2 Defaults
  steamSafe: true,
  neutralizeStrength: 85,
  alphaBias: 10
};

// src/constants/gacha.ts
var CHIBI_STYLE_CONFIG = {
  standard: {
    label: "Standard",
    icon: "fa-person",
    suffix: "anatomically standard human proportions, head-to-body ratio 1:7, realistic silhouette, tall posture",
    desc: "Natural, realistic human scale."
  },
  deformed_4h: {
    label: "4-Head",
    icon: "fa-child",
    suffix: "semi-deformed proportions, 4-heads tall, head-to-body ratio 1:3, youthful cute silhouette, stylized limbs",
    desc: 'Youthful "Puchi" style proportions.'
  },
  chibi_3h: {
    label: "3-Head",
    icon: "fa-child-reaching",
    suffix: "classic chibi proportions, 3-heads tall, head-to-body ratio 1:2, large expressive head, short compact limbs, gacha sprite style",
    desc: "The gold standard for gacha sprites."
  },
  micro_2h: {
    label: "Micro (2-H)",
    icon: "fa-baby",
    suffix: "extreme chibi proportions, micro scale, 2-heads tall, head is 50% of total height, tiny body, nendoroid sticker style",
    desc: "Maximum cuteness. Tiny body, massive head."
  }
};
var GACHA_ASSET_PRESETS = [
  {
    name: "Vassal Card",
    ratio: "3:4",
    icon: "fa-id-card",
    suffix: "Waist-up shot of a single anime character (no group), centered, direct gaze, stoic expression, high-quality polished cel-shaded game art, no background or minimal flat color, character only.",
    bgMode: "solid",
    framing: "waist-up"
  },
  {
    name: "Battle Sprite",
    ratio: "1:1",
    icon: "fa-sword",
    suffix: "Full-body sprite, standing, frontal view, vivid and clear costume or armor details, clean cel-shading, lively pose. Style is polished and visually appealing, designed for tactical RPG battle screens. [STRICT NEGATIVE: no moe, no shining eyes, not overly cute, not generic anime style, no exaggerated expressions, no kawaii]",
    bgMode: "solid",
    chibi: true,
    framing: "full-body"
  },
  {
    name: "Avatar Icon",
    ratio: "1:1",
    icon: "fa-circle-user",
    suffix: "Headshot / Close-up of a single character, focus entirely on the head and face, centered, direct gaze, solid white background, clean polished game art style.",
    bgMode: "solid",
    framing: "head-only"
  },
  {
    name: "Chambers CG",
    ratio: "16:9",
    icon: "fa-couch",
    suffix: "Full character depicted in a highly detailed personal chamber or room tailored specifically to the character's race, class, and personality. The setting MUST be located within the dark and imposing Castle of the Demon Lord. For example, a Prime Titan might have a massive stone cavern with chains, while a noble vampire might have a gothic study. The room should perfectly reflect their nature. Relaxed/at ease pose, soft evening or ambient light, cinematic depth, immersive setting, polished high-quality gacha game CG illustration.",
    bgMode: "scene",
    framing: "full-body"
  },
  {
    name: "Dialogue Portrait",
    ratio: "3:4",
    icon: "fa-comments",
    suffix: "Anime character close-up portrait, waist-up to shoulders, character faces 45\xB0 to viewer\u2019s left, subtle facial emotions, natural posture, focus on face and upper body only, no background, no effects, clean transparent asset for dialogue UI.",
    bgMode: "solid",
    framing: "bust"
  },
  {
    name: "Splash Art",
    ratio: "16:9",
    icon: "fa-fire",
    suffix: "Epic dynamic splash illustration for gacha game, single character full-body, dramatic pose, vibrant action movement, centered composition, highly detailed background, masterpiece lighting, sense of scale, cinematic drama.",
    bgMode: "scene",
    framing: "full-body"
  },
  {
    name: "Full Portrait",
    ratio: "9:16",
    icon: "fa-user",
    suffix: "Full body character, fully visible from head to toe, standing, stylish RPG-style costume, detailed and expressive posture, clean polished cel-shading, high-quality illustration suitable for gacha summon view or collection screen.",
    bgMode: "scene",
    framing: "full-body"
  }
];
var DEFAULT_GACHA_ASSETS = GACHA_ASSET_PRESETS.map((p, idx) => ({
  id: `default-${idx}`,
  name: p.name,
  aspectRatio: p.ratio,
  size: "1K",
  promptSuffix: p.suffix,
  imageUrl: null,
  status: "pending",
  bgConfig: { ...DEFAULT_BACKGROUND_CONFIG, mode: p.bgMode || "auto", removeHoles: true, healingPower: 100 },
  chibiConfig: p.chibi ? {
    enabled: true,
    proportions: "simple",
    headStyle: "realistic",
    bodyStyle: "geometric",
    focus: p.name === "Battle Sprite" ? "detailed" : "kawaii",
    presetProportion: p.name === "Battle Sprite" ? "deformed_4h" : "chibi_3h",
    bodyRatio: p.name === "Battle Sprite" ? "1:4" : "1:2"
  } : { enabled: false, proportions: "simple", headStyle: "realistic", bodyStyle: "geometric", focus: "kawaii" },
  framing: p.framing || "full-body"
}));

// src/constants/framing.ts
var SHOT_DISTANCE_PRESETS = [
  {
    id: "extreme_close_up",
    code: "ECU",
    label: "ECU \u2014 Extreme Close-Up",
    shortDescription: "Tiny facial detail",
    description: "Tiny facial detail, such as an eye, lips, or another specific feature.",
    aliases: ["ecu"]
  },
  {
    id: "big_close_up",
    code: "BCU",
    label: "BCU \u2014 Big Close-Up",
    shortDescription: "Entire face, forehead to chin",
    description: "Entire face, from forehead to chin, with very little surrounding space.",
    aliases: ["bcu"]
  },
  {
    id: "close_up",
    code: "CU",
    label: "CU \u2014 Close-Up",
    shortDescription: "Head and face dominate",
    description: "Head and face dominate the image; shoulders may be partially visible.",
    aliases: ["cu", "head-only", "headshot"]
  },
  {
    id: "medium_close_up",
    code: "MCU",
    label: "MCU \u2014 Medium Close-Up",
    shortDescription: "Head and shoulders",
    description: "Head and shoulders, typically cropped around the upper chest.",
    aliases: ["mcu"]
  },
  {
    id: "bust_shot",
    code: "BUST",
    label: "BUST \u2014 Bust Shot",
    shortDescription: "Chest up, upper torso",
    description: "Head, shoulders, and upper torso, usually ending around the chest.",
    aliases: ["bust", "chest-up"]
  },
  {
    id: "medium_shot",
    code: "MS",
    label: "MS \u2014 Medium Shot",
    shortDescription: "Head to waist",
    description: "Head to waist; hands and waist-level props can be visible.",
    aliases: ["ms", "waist-up", "half-body"]
  },
  {
    id: "medium_long_shot",
    code: "MLS",
    label: "MLS \u2014 Medium-Long Shot",
    shortDescription: "Head to mid-thigh",
    description: "Head to mid-thigh; shows more clothing and body language.",
    aliases: ["mls"]
  },
  {
    id: "three_quarter_shot",
    code: "3/4",
    label: "3/4 \u2014 Three-Quarter Shot",
    shortDescription: "Head to knees or lower legs",
    description: "Head to knees or lower legs, depending on the specified crop.",
    aliases: ["three_quarter", "3-4", "three-quarter"]
  },
  {
    id: "american_shot",
    code: "AS",
    label: "AS \u2014 American Shot",
    shortDescription: "Head to mid-thigh (holster crop)",
    description: "Head to mid-thigh, traditionally used to show holstered weapons and posture.",
    aliases: ["as", "cowboy_shot", "cowboy-shot"]
  },
  {
    id: "full_shot",
    code: "FS",
    label: "FS \u2014 Full Shot",
    shortDescription: "Head to feet, fills frame",
    description: "Entire character from head to feet, filling most of the vertical frame.",
    aliases: ["fs", "full-body", "full_body"]
  },
  {
    id: "long_shot",
    code: "LS",
    label: "LS \u2014 Long Shot",
    shortDescription: "Character with surrounding space",
    description: "Entire character appears smaller, with generous surrounding space.",
    aliases: ["ls"]
  },
  {
    id: "extreme_long_shot",
    code: "ELS",
    label: "ELS \u2014 Extreme Long Shot",
    shortDescription: "Environment dominates",
    description: "Character occupies a small part of the image; environment dominates.",
    aliases: ["els"]
  },
  {
    id: "very_wide_shot",
    code: "VWS",
    label: "VWS \u2014 Very Wide Shot",
    shortDescription: "Distant scale in broad setting",
    description: "Character shown at a distance within a broad setting; often used for establishing scale.",
    aliases: ["vws"]
  }
];
var normalizeFramingId = (val) => {
  if (!val) return "full_shot";
  const clean = val.toLowerCase().trim();
  for (const preset of SHOT_DISTANCE_PRESETS) {
    if (preset.id === clean || preset.code.toLowerCase() === clean) return preset.id;
    if (preset.aliases?.some((a) => a.toLowerCase() === clean)) return preset.id;
  }
  return clean;
};

// src/constants/artStyles.ts
var ART_STYLES = [
  { id: "none", name: "No Style", promptSnippet: "", description: "Uses only your prompt without any additional stylistic bias.", category: "Other" },
  { id: "no_ai_slop", name: "No AI Slop (Authentic / Anti-Slop)", promptSnippet: ", [NO AI SLOP]: authentic human-crafted look, matte tactile surfaces with natural micro-imperfections, subtle grain and material wear, slightly asymmetric candid composition, off-center natural framing, single motivated physical light source, realistic deep shadows, restrained muted natural color palette, varied intentional level of detail with quiet breathing room, honest lived-in details, [STRICT NEGATIVE]: no AI slop, no plastic or glossy sheen, no airbrushed skin, no 3D render look, no Unreal Engine/Octane aesthetic, no harsh rim light or glowing halos, no volumetric haze everywhere, no teal-and-orange grading, no neon cyan or purple gradients, no yellow tint filter, no oversaturation, no dead-center hyper-symmetry, no over-rendered noise", description: "Strips typical AI gloss, plastic textures, rim-light halos, neon/teal-orange palettes, and sterile symmetry in favor of tactile imperfections and natural lighting.", category: "Other" },
  { id: "kingdoms_divided_char", name: "Kingdoms Divided (Feudal Fantasy)", promptSnippet: ", kingdoms divided character art style, visual novel character dialogue sprite, detailed anime-influenced medieval fantasy illustration, painterly digital art, soft clean linework, tactile cloth and leather textures, mature refined character design, natural diffused ambient daylight, soft realistic shadows, no harsh rim light, isolated on solid white background", description: "Tactile medieval feudal fantasy character art with stylized anime facial aesthetics, rich painterly fabric textures, and soft natural daylight.", category: "Game Art", exampleUrl: "/styles/kingdoms_divided_character.png" },
  { id: "pixel_art", name: "2D Pixel Art (16-bit)", promptSnippet: ", pixel art style, 16-bit, retro game asset, dithering, vibrant", description: "Retro 16-bit game aesthetic with visible pixels and dithering.", category: "Retro" },
  { id: "80s_fantasy", name: "80s Dark Fantasy", promptSnippet: ", 80s dark fantasy style, frank frazetta style, boris vallejo style, oil painting, dramatic muscles, epic poses, misty background, retro fantasy cover art", description: "Retro fantasy cover art with dramatic muscles, epic poses, and mist.", category: "Retro" },
  { id: "anime", name: "Anime / Manga", promptSnippet: ", anime style, cel shaded, vibrant colors, studio ghibli inspired, high quality", description: "Clean lines, cel-shading, and vibrant colors inspired by high-quality Japanese animation.", category: "Anime/Manga" },
  { id: "anime_game", name: "Anime Game Style", promptSnippet: ", anime game style, genshin impact aesthetic, honkai star rail style, vibrant cel-shaded, clean gradients, soft shadows, high-quality 3d anime render look, polished surfaces", description: "Vibrant and clean cel-shaded look matching high-budget modern anime games like Genshin Impact.", category: "Game Art" },
  { id: "arknights_tactical", name: "Arknights Style", promptSnippet: ", arknights style, tactical anime aesthetic, techwear, urban fantasy, muted colors with vibrant highlights, professional gacha splash art, detailed materials, gritty but polished", description: "Tactical techwear and urban fantasy aesthetic with professional gacha game splash art quality.", category: "Game Art" },
  { id: "art_deco", name: "Art Deco / Dwarven", promptSnippet: ", art deco style, geometric shapes, gold and brass, symmetric, bold lines, metallic textures, dwarven architecture influence, luxury", description: "Geometric luxury with gold, brass, and symmetric bold lines.", category: "Abstract/UI" },
  { id: "art_nouveau", name: "Art Nouveau", promptSnippet: ", art nouveau style, alphonse mucha inspired, decorative organic lines, floral borders, flat colors, elegant, stylized, golden age illustration", description: "Elegant, decorative organic lines and floral motifs inspired by Alphonse Mucha.", category: "Traditional" },
  { id: "biomech", name: "Biomechanical", promptSnippet: ", biomechanical style, H.R. Giger inspired, organic machinery, dark, intricate details, metallic flesh, creepy, surreal", description: "Surreal blend of organic and mechanical elements, often dark and intricate.", category: "Digital Painting" },
  { id: "blueprint", name: "Blueprint / Sketch", promptSnippet: ", blueprint style, technical drawing, white lines on blue background, schematic, rough sketch, construction lines", description: "Technical schematic look with white lines on a blue background.", category: "Abstract/UI" },
  { id: "celestial", name: "Celestial / Cosmic", promptSnippet: ", celestial style, starry night, nebula clouds, constellations, gold and dark blue, divine beings, glowing eyes, magic", description: "Starry and divine with nebula clouds, constellations, and gold/blue tones.", category: "Digital Painting" },
  { id: "charcoal", name: "Charcoal Sketch", promptSnippet: ", charcoal sketch style, rough texture, expressive strokes, black and white, dramatic lighting, messy, artistic", description: "Rough, expressive black and white strokes with dramatic lighting.", category: "Traditional" },
  { id: "chibi", name: "Chibi Art Style", promptSnippet: ", chibi-inspired style, cute stylization, simplified shapes, rounded proportions, vibrant colors, soft shading, sticker-like illustration, playful and expressive design", description: "Cute stylized look with simplified shapes, vibrant colors, and soft shading. Works for characters, creatures, monsters, and items.", category: "Anime/Manga" },
  { id: "classic_tcg", name: "Classic TCG", promptSnippet: ", traditional card game art style, digital painting, vibrant, clean composition, high fantasy, polished, reminiscent of MTG or Hearthstone", description: "The gold standard for digital card art\u2014clear, professional, and evocative.", category: "Game Art" },
  { id: "clay", name: "Claymation", promptSnippet: ", claymation style, plasticine texture, stop motion look, soft lighting, depth of field, tactile, handmade feel, aardman style", description: "Tactile plasticine texture with a stop-motion animation look.", category: "Other" },
  { id: "cozy_cottage", name: "Cozy Cottagecore", promptSnippet: ", cozy cottagecore style, warm lighting, soft textures, whimsical, inviting, pastel and earth tones, detailed background, ghibli background style", description: "Warm, whimsical, and inviting with pastel tones and soft textures.", category: "Digital Painting" },
  { id: "cyberpunk", name: "Cyberpunk", promptSnippet: ", cyberpunk style, neon lights, futuristic, high tech, low life, detailed sci-fi", description: "High-contrast neon lights, futuristic tech, and gritty urban environments.", category: "Game Art" },
  { id: "dark_souls", name: "Dark Fantasy", promptSnippet: ", dark fantasy style, grim, gritty, eldritch, detailed textures, dramatic lighting, souls-like", description: "Grim, gritty atmosphere with eldritch elements and heavy, dramatic shadows.", category: "Game Art" },
  { id: "ethereal", name: "Ethereal / Dreamy", promptSnippet: ", ethereal style, dreamlike, soft focus, glowing light, bioluminescence, pastel gradients, floating particles, divine, celestial", description: "Dreamlike and soft with glowing lights, bioluminescence, and pastel gradients.", category: "Digital Painting" },
  { id: "fate_anime", name: "Fate Series (Ufotable)", promptSnippet: ", fate series anime style, ufotable studio style, high-end digital animation, cinematic lighting, sharp shadows, high contrast, epic fantasy, masterpiece, vibrant magical effects", description: "Cinematic lighting, sharp outlines, and high-contrast shadows typical of Ufotable's Fate adaptations.", category: "Anime/Manga" },
  { id: "noir", name: "Film Noir", promptSnippet: ", film noir style, black and white, high contrast, dramatic shadows, venetian blinds, detective, mystery, moody, cinematic", description: "Black and white cinematic style with high contrast and dramatic shadows.", category: "Retro" },
  { id: "vector", name: "Flat Vector", promptSnippet: ", flat vector art, clean lines, minimalist, modern ui style, scalable graphics", description: "Clean, minimalist lines and flat colors, suitable for modern UI icons.", category: "Abstract/UI" },
  { id: "gothic", name: "Gothic Horror", promptSnippet: ", gothic style, vampires, castles, red velvet, dark shadows, romantic horror, intricate lace, candlelight, classic dracula style", description: "Romantic horror with dark shadows, red velvet, intricate lace, and candlelight.", category: "Digital Painting" },
  { id: "grimdark", name: "Grimdark", promptSnippet: ", grimdark style, gritty, dirty, war-torn, dark atmosphere, muted colors, high contrast, heavy shadows, warhammer style", description: "War-torn, dirty, and oppressive atmosphere with muted colors and high contrast.", category: "Game Art" },
  { id: "high_fantasy", name: "High Fantasy (Classic)", promptSnippet: ", high fantasy style, detailed digital painting, magic the gathering art style, epic scale, realistic lighting, sharp details, dungeons and dragons style", description: "Epic scale and realistic lighting akin to Magic: The Gathering or D&D art.", category: "Digital Painting" },
  { id: "impressionist", name: "Impressionist", promptSnippet: ", impressionist style, claude monet style, loose brushwork, vibrant light, capturing the moment, lack of fine detail, atmospheric", description: "Loose brushwork focusing on vibrant light and atmosphere over fine detail.", category: "Traditional" },
  { id: "ink_wash", name: "Ink & Wash", promptSnippet: ", ink and wash style, sumi-e, watercolor wash, expressive brushstrokes, black and white with accent color, minimalist, traditional asian art", description: "Minimalist traditional Asian style with expressive black ink brushstrokes.", category: "Traditional" },
  { id: "arknights", name: "Legion / Arknights (Classic)", promptSnippet: ", masterwork, sharp black outlines, clean cel-shaded, bold vibrant colors, metallic texture details, urban fantasy aesthetic", description: "High-polish modern anime style with heavy outlines and professional game asset rendering.", category: "Game Art" },
  { id: "eldritch", name: "Lovecraftian Horror", promptSnippet: ", eldritch horror style, cosmic horror, tentacles, madness, dark fog, scary, creeping unease, detailed organic textures, bloodborne style", description: "Cosmic horror with creeping unease, organic textures, and dark fog.", category: "Digital Painting" },
  { id: "apose_concept", name: "A-Pose Concept Art", promptSnippet: ", standing in a strict A-pose, arms outstretched at 45 degrees, character design sheet, concept art turnaround, blank neutral background, symmetrical stance, high-end 3D game studio concept art, full body visible", description: "Forces the character into a strict A-pose ideal for 3D modeling reference or 2D rigging. Blank background, highly symmetrical.", category: "Game Art" },
  { id: "lost_ark_kr_arpg", name: "KR ARPG / Dark Gothic", promptSnippet: ", dark gothic-fantasy aesthetic, korean isometric arpg style, premium anime-influenced character design, high-contrast monochromatic scheme, obsidian black and pure white, painterly digital rendering, soft-brushed gradients, sharp technical borders, precise edge-highlights on metals, ethereal glassmorphism vfx", description: "High-fidelity dark gothic-fantasy typical of Korean ARPGs. Strong obsidian/white contrast, painterly rendering with precise metallic edges, and ethereal VFX.", category: "Game Art" },
  { id: "low_poly", name: "Low Poly 3D", promptSnippet: ", low poly style, 3d render, flat shading, geometric shapes, retro game aesthetic, sharp edges, vibrant", description: "3D render style with flat shading and visible geometric shapes.", category: "Game Art" },
  { id: "tapestry", name: "Medieval Tapestry", promptSnippet: ", medieval tapestry style, woven fabric texture, flat perspective, historical illustration, muted earth tones, embroidery details", description: "Woven fabric texture with flat perspective mimicking medieval embroidery.", category: "Traditional" },
  { id: "mosaic", name: "Mosaic", promptSnippet: ", mosaic style, tile art, fragmented images, grout lines, texture, ancient roman aesthetic, decorative", description: "Fragmented tile art with visible grout lines and ancient aesthetic.", category: "Traditional" },
  { id: "papercut", name: "Papercut / Diorama", promptSnippet: ", papercut art style, layered paper, shadow box effect, depth of field, craft aesthetic, simple shapes, textured paper", description: "Layered paper aesthetic with shadow box depth and simple, textured shapes.", category: "Abstract/UI" },
  { id: "sketchbook", name: "Pencil Sketch", promptSnippet: ", hand-drawn pencil sketch, cross-hatching, graphite textures, rough expressive lines, sketchbook aesthetic, graphite on paper", description: "An informal, artistic look that looks like it came straight from a concept artist's notebook.", category: "Traditional" },
  { id: "photorealistic", name: "Photorealistic / Lifelike", promptSnippet: ", photorealistic, 8k uhd, highly detailed lifelike texture, raw photo, f/1.8, cinematic lighting, sharp focus, highly detailed skin textures, realistic human eyes, professional studio photography, detailed hair strands, depth of field, [STRICT NEGATIVE]: no anime, no drawing, no illustration, no digital painting, no cartoon, no stylized features", description: "Hyper-realistic photographic style. Ideal for editing real human photos, portraits, or creating lifelike textures.", category: "Digital Painting" },
  { id: "post_apoc", name: "Post-Apocalyptic", promptSnippet: ", post-apocalyptic style, wasteland, ruins, rust, scavenged gear, dust, orange and teal, survivalist, mad max style", description: "Wasteland aesthetic with ruins, rust, dust, and scavenged gear.", category: "Digital Painting" },
  { id: "retro_8bit_micro", name: "Retro 8-bit Micro-Sprite", promptSnippet: ", 2d pixel art, 16x16 micro-sprite, retro 8-bit emulation, chibi proportions, exaggerated head-to-body ratio, abstracted facial features, single-pixel eyes, no mouth, limited color palette, flat fill, no shading, no gradients, no anti-aliasing, hard 1-pixel solid black border, top-down RPG style, sprite sheet layout, walk cycle frames", description: "Retro 2D pixel-art chibi sprite animation for top-down RPG games, using low resolution (16x16), limited colors, and frame-based sprite sheets.", category: "Retro" },
  { id: "retro_comic", name: "Retro Comic", promptSnippet: ", retro comic book style, bold black outlines, halftone patterns, vibrant flat colors, graphic novel aesthetic, dynamic composition, ben-day dots", description: "Bold black outlines, halftone patterns, and vibrant flat colors like old comics.", category: "Retro" },
  { id: "synthwave", name: "Retro Synthwave", promptSnippet: ", synthwave style, 80s retro, neon grid, magenta and cyan, sunset, futuristic, outrun aesthetic, digital glitch", description: "80s retro-futurism with neon grids, magenta/cyan palette, and sunsets.", category: "Retro" },
  { id: "stained_glass", name: "Stained Glass", promptSnippet: ", stained glass style, vibrant translucent colors, black lead outlines, light passing through, geometric patterns, religious art style", description: "Vibrant translucent colors separated by bold black lead outlines.", category: "Traditional" },
  { id: "steampunk", name: "Steampunk", promptSnippet: ", steampunk style, victorian era technology, brass and copper, gears, steam, intricate mechanical details, sepia tones", description: "Victorian technology with brass, copper, gears, and steam elements.", category: "Digital Painting" },
  { id: "storybook", name: "Storybook", promptSnippet: ", storybook illustration, hand drawn, colored pencil, texture, whimsical, soft edges, children's book style, beatrix potter inspired", description: "Hand-drawn, colored pencil look with soft edges suitable for children's books.", category: "Traditional" },
  { id: "tarot", name: "Tarot Card", promptSnippet: ", tarot card art style, symbolic, decorative, gold leaf details, heavy outlines, mystical, allegory, mucha inspired composition", description: "Symbolic and decorative with gold leaf details and heavy outlines.", category: "Traditional" },
  { id: "ukiyo_e", name: "Ukiyo-e Woodblock", promptSnippet: ", ukiyo-e style, japanese woodblock print, flat perspective, bold outlines, textured paper, traditional pigment colors, hokusai inspired", description: "Japanese woodblock print style with flat perspective and bold outlines.", category: "Traditional" },
  { id: "watercolor", name: "Watercolor", promptSnippet: ", watercolor style, soft edges, artistic, flowing colors, paper texture, dreamy", description: "Soft, flowing edges with paper texture and artistic, dreamy color blends.", category: "Traditional" }
];

// src/services/promptTemplates.ts
var KEY_COLOR_NAMES = {
  "#FFFFFF": "WHITE",
  "#000000": "BLACK",
  "#00FF00": "GREEN",
  "#FF00FF": "MAGENTA",
  "#0000FF": "BLUE",
  "#FF0000": "RED",
  "#00FFFF": "CYAN",
  "#FFFF00": "YELLOW",
  "#808080": "GREY"
};
var describeKeyColor = (hex) => {
  const key = (hex || "#FFFFFF").toUpperCase();
  return KEY_COLOR_NAMES[key] ? `${KEY_COLOR_NAMES[key]} (${key})` : key;
};
var transparentKey = (bgConfig) => bgConfig.mode === "transparent" ? "#FFFFFF" : bgConfig.keyColor || "#FFFFFF";
var flatKeyBackgroundLine = (bgConfig) => `Render the subject on a perfectly flat solid ${describeKeyColor(transparentKey(bgConfig))} background: no texture, gradient, shadow or environment.
`;
var NO_TEXT_NEGATIVE = `AVOID: text, labels, watermarks, signatures, logos, UI elements, speech bubbles.
`;
var ANATOMY_NEGATIVE = `ANATOMY: no extra, missing or merged limbs, fingers or heads.
`;
var undeadAnatomyLine = (prompt) => /\b(undead|skeleton|skeletal|skull|lich)\b/i.test(prompt || "") ? `UNDEAD ANATOMY: keep the skull intact with the lower jaw attached, and the head in proportion to the body.
` : "";
var gameContextLine = (gameContext, label = "GAME CONTEXT") => {
  const parts = [gameContext?.setting, gameContext?.tone].map((v) => typeof v === "string" ? v.trim().replace(/[.\s]+$/, "") : "").filter(Boolean);
  return parts.length ? `${label}: ${parts.join(". ")}.
` : "";
};
var resolveArtStyleSnippet = (styleInput, activeArtStyle, projectName, customStyles) => {
  if (!styleInput || !styleInput.trim()) {
    return activeArtStyle?.promptSnippet || "";
  }
  const raw = styleInput.trim();
  const lower = raw.toLowerCase();
  if (["none", "no style", "no_style"].includes(lower)) {
    return "";
  }
  if (["default", "project", "active", "current", "auto"].includes(lower)) {
    return activeArtStyle?.promptSnippet || "";
  }
  if (raw.includes(",") || raw.split(/\s+/).length > 6) {
    return raw.startsWith(",") ? raw : `, ${raw}`;
  }
  if (projectName) {
    const projLower = projectName.toLowerCase();
    if (lower === projLower || lower.includes(projLower) || projLower.includes(lower)) {
      if (activeArtStyle?.promptSnippet) {
        return activeArtStyle.promptSnippet;
      }
    }
  }
  const allStyles = [...customStyles || [], ...ART_STYLES];
  const byId = allStyles.find((s) => s.id.toLowerCase() === lower);
  if (byId) return byId.promptSnippet;
  const byName = allStyles.find((s) => s.name.toLowerCase() === lower);
  if (byName) return byName.promptSnippet;
  const normalizedSearch = lower.replace(/\s+(art\s+)?style$/, "").trim();
  const bySub = allStyles.find(
    (s) => s.id.toLowerCase() === normalizedSearch || s.name.toLowerCase() === normalizedSearch || s.id.toLowerCase().includes(normalizedSearch) || s.name.toLowerCase().includes(normalizedSearch) || normalizedSearch.includes(s.id.toLowerCase()) || normalizedSearch.includes(s.name.toLowerCase())
  );
  if (bySub) return bySub.promptSnippet;
  if (raw.split(/\s+/).length > 3) {
    return `, ${raw}`;
  }
  if (activeArtStyle?.promptSnippet && !activeArtStyle.promptSnippet.toLowerCase().includes(lower)) {
    return `${activeArtStyle.promptSnippet}, ${raw}`;
  }
  return raw.startsWith(",") ? raw : `, ${raw}`;
};
var getShotDistanceFramingDirective = (framing) => {
  const norm = normalizeFramingId(framing);
  switch (norm) {
    case "extreme_close_up":
      return `
FRAMING: EXTREME CLOSE-UP (ECU). Extreme close-up shot: Focus intensely on a tiny facial detail, such as an eye, lips, or another specific feature. The detail fills the entire frame. No full face or body visible.
`;
    case "big_close_up":
      return `
FRAMING: BIG CLOSE-UP (BCU). Big close-up shot: Crop tightly to the character's entire face, from forehead to chin, with very little surrounding space. The face completely dominates the frame. No shoulders or torso visible.
`;
    case "close_up":
      return `
FRAMING: CLOSE-UP (CU). Close-up portrait: Character's head and face dominate the image; shoulders may be partially visible. Top of hair may touch the top frame edge. No lower torso or legs.
`;
    case "medium_close_up":
      return `
FRAMING: MEDIUM CLOSE-UP (MCU). Medium close-up portrait: Head and shoulders shot, typically cropped around the upper chest. Focus is on facial expressions and shoulder attire.
`;
    case "bust_shot":
      return `
FRAMING: BUST SHOT (BUST). Bust shot: Head, shoulders, and upper torso, usually ending around the chest. Arms cropped at mid-bicep. Lower torso, waist, and legs must NOT be visible.
`;
    case "medium_shot":
      return `
FRAMING: MEDIUM SHOT (MS). Medium shot / Waist-up portrait: Crop strictly from head to waist. Hands and waist-level props can be visible. Legs, knees, and feet must NOT be visible under any circumstance. Upper body fills 60-80% of the vertical frame.
`;
    case "medium_long_shot":
      return `
FRAMING: MEDIUM-LONG SHOT (MLS). Medium-long shot: Crop from head to mid-thigh. Shows more clothing, posture, and body language while retaining facial clarity. Knees and feet are cropped out.
`;
    case "three_quarter_shot":
      return `
FRAMING: THREE-QUARTER SHOT (3/4). Three-quarter shot: Crop from head to knees or lower legs. Shows almost the full body including posture and weapons, with feet cropped off.
`;
    case "american_shot":
      return `
FRAMING: AMERICAN SHOT (AS). American shot (Cowboy shot): Crop from head to mid-thigh, traditionally composed to clearly feature holstered weapons, belts, and confident posture.
`;
    case "full_shot":
      return `
FRAMING: FULL SHOT (FS). Full shot / Head-to-toe: The entire character from the top of the head to the bottom of the feet MUST be fully visible, filling most of the vertical frame. Do NOT cut off feet or head.
`;
    case "long_shot":
      return `
FRAMING: LONG SHOT (LS). Long shot: The entire character appears smaller in the frame with generous surrounding space and visible environment around them. Full body visible from head to toe.
`;
    case "extreme_long_shot":
      return `
FRAMING: EXTREME LONG SHOT (ELS). Extreme long shot: Character occupies a small part of the image; the vast surrounding environment dominates the composition. Character is small but recognizable.
`;
    case "very_wide_shot":
      return `
FRAMING: VERY WIDE SHOT (VWS). Very wide shot: Character is shown at a distance within a broad, expansive setting; used for establishing vast scale and environmental grandeur.
`;
    case "seated_desk":
      return `
[FRAMING & SPATIAL STAGING]: PULL-BACK WIDE MEDIUM SHOT. The character is sitting in a chair BEHIND a large wooden desk. The desk is placed horizontally across the foreground, between the character and the camera. The character's upper body and hands are visible behind the desk surface. The desk surface is clearly shown with items that suit the character and setting. Camera is pulled back at a comfortable distance showing the room environment and desk in full context.
`;
    default:
      return `
FRAMING: FULL SHOT (FS). You MUST show the entire character from head to toe.
`;
  }
};
var detectPromptFraming = (prompt) => {
  if (!prompt) return null;
  const p = prompt.toLowerCase();
  if (/(full[\s-]?body|full[\s-]?shot|\bfs\b|head to toe|entire character)/i.test(p)) {
    return "full_shot";
  }
  if (/(extreme long[\s-]?shot|\bels\b)/i.test(p)) {
    return "extreme_long_shot";
  }
  if (/(very wide[\s-]?shot|\bvws\b|establishing scale)/i.test(p)) {
    return "very_wide_shot";
  }
  if (/(long[\s-]?shot|wide shot)/i.test(p)) {
    return "long_shot";
  }
  if (/(three[\s-]?quarter[\s-]?shot|\b3\/4\b|knee[\s-]?up)/i.test(p)) {
    return "three_quarter_shot";
  }
  if (/(american[\s-]?shot|cowboy[\s-]?shot)/i.test(p)) {
    return "american_shot";
  }
  if (/(medium[\s-]?long[\s-]?shot|\bmls\b|mid[\s-]?thigh shot)/i.test(p)) {
    return "medium_long_shot";
  }
  if (/(behind (?:a |the )?desk|behind (?:a |the )?table|sitting behind|seated behind)/i.test(p)) {
    return "seated_desk";
  }
  if (/(waist[\s-]?up|medium shot|half[\s-]?body|seated|sitting at (?:a |the )?desk|sitting at (?:a |the )?table)/i.test(p)) {
    return "medium_shot";
  }
  if (/(bust[\s-]?shot|\bbust\b|chest[\s-]?up|upper torso)/i.test(p)) {
    return "bust_shot";
  }
  if (/(extreme close[\s-]?up|\becu\b|macro face|eye close[\s-]?up|lips close[\s-]?up)/i.test(p)) {
    return "extreme_close_up";
  }
  if (/(big close[\s-]?up|\bbcu\b|full face close[\s-]?up)/i.test(p)) {
    return "big_close_up";
  }
  if (/(medium close[\s-]?up|\bmcu\b)/i.test(p)) {
    return "medium_close_up";
  }
  if (/(close[\s-]?up|headshot|head[\s-]?shot|profile pic|profile picture|avatar)/i.test(p)) {
    return "close_up";
  }
  if (/\bportrait\b(?![\s-]+(?:orientation|aspect|format|mode|ratio|layout))/i.test(p)) {
    return "medium_shot";
  }
  return null;
};
var matchesKeyword = (prompt, keywords) => {
  if (!prompt) return false;
  const escaped = keywords.map((k) => k.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/\s+/g, "\\s+"));
  return new RegExp(`\\b(?:${escaped.join("|")})(?:s|es)?\\b`, "i").test(prompt);
};
var isCharacterPrompt = (prompt) => {
  const characterKeywords = [
    "character",
    "person",
    "man",
    "men",
    "woman",
    "women",
    "girl",
    "boy",
    "knight",
    "mage",
    "warrior",
    "hero",
    "villain",
    "creature",
    "monster",
    "human",
    "elf",
    "dwarf",
    "orc",
    "goblin",
    "portrait",
    "full body",
    "standing",
    "pose",
    "outfit",
    "clothing",
    "face",
    "eyes",
    "hair",
    "skin",
    "body type",
    "anatomy",
    "npc",
    "player",
    "avatar",
    "soldier",
    "paladin",
    "rogue",
    "thief",
    "assassin",
    "priest",
    "cleric",
    "druid",
    "monk",
    "bard",
    "warlock",
    "sorcerer",
    "necromancer",
    "demon",
    "angel",
    "god",
    "goddess",
    "king",
    "queen",
    "prince",
    "princess",
    "lord",
    "lady",
    "villager",
    "merchant",
    "blacksmith",
    "guard"
  ];
  return matchesKeyword(prompt, characterKeywords);
};
var isMapPrompt = (prompt) => {
  const mapKeywords = [
    "map",
    "isometric",
    "3d map",
    "environment",
    "landscape",
    "terrain",
    "forest",
    "dungeon",
    "castle",
    "city",
    "town",
    "village",
    "room",
    "interior",
    "exterior",
    "world map",
    "region",
    "building",
    "structure",
    "architecture"
  ];
  return matchesKeyword(prompt, mapKeywords);
};
var isMagicCirclePrompt = (prompt) => {
  const magicKeywords = [
    "magic circle",
    "rune",
    "sigil",
    "pentagram",
    "glyph",
    "spell circle",
    "summoning circle",
    "arcane circle",
    "enchantment circle",
    "symbol",
    "icon",
    "logo",
    "crest",
    "emblem"
  ];
  return matchesKeyword(prompt, magicKeywords);
};
var buildUIReimaginePrompt = (userPrompt, gameContext, styleSnippet, changeBg, uiMood, uiElements, uiColors, uiArchetype, uiMaterial, lockPositions = false) => {
  let fullPrompt = `UI DESIGN & HUD OVERHAUL TASK.
`;
  fullPrompt += `OBJECTIVE: Create a professional, clear, and functional game interface layer.
`;
  if (uiArchetype) {
    fullPrompt += `INTERFACE ARCHETYPE: Use a ${uiArchetype.replace("-", " ")} structural framework.
`;
  }
  if (uiMaterial) {
    fullPrompt += `SURFACE MATERIAL: Apply a ${uiMaterial.replace("-", " ")} finish to all HUD elements.
`;
  }
  if (uiMood) {
    fullPrompt += `INTERFACE STYLE/MOOD: ${uiMood}
`;
  }
  if (uiColors) {
    fullPrompt += `COLOR THEME: Use Primary ${uiColors.primary} for accent/highlight and Secondary ${uiColors.secondary} for base elements. Ensure high contrast and legibility.
`;
  }
  if (uiElements && uiElements.length > 0) {
    fullPrompt += `COMPONENTS TO PRIORITIZE: ${uiElements.join(", ")}.
`;
  }
  fullPrompt += `CORE THEME: ${userPrompt || "Professional game interface"}
`;
  if (gameContext.setting || gameContext.tone) {
    fullPrompt += gameContextLine(gameContext, "NARRATIVE CONTEXT");
  }
  if (styleSnippet) {
    fullPrompt += `RENDER STYLE: ${styleSnippet}
`;
  }
  if (lockPositions) {
    fullPrompt += `
[STRICT LAYOUT LOCK]: RETAIN THE EXACT SPATIAL COORDINATES AND LAYOUT STRUCTURE of all existing UI components. Do NOT reposition buttons, health bars, or maps. Only reimagine their visual style and material.
`;
  }
  if (!changeBg) {
    fullPrompt += `
[STRICT CONSTRAINT]: PRESERVE ORIGINAL ART. Do NOT modify characters or the background environment. ONLY overlay the UI elements.
`;
  } else {
    fullPrompt += `
[PERMISSION]: REIMAGINE FULL SCENE. Adjust background art to seamlessly integrate with the new UI theme.
`;
  }
  fullPrompt += `
TECHNICAL QUALITY SPECS:
`;
  fullPrompt += `- NO GLOW/BLOOM ARTIFACTS: UI elements must be crisp and sharp.
`;
  fullPrompt += `- LEGIBILITY: HUD components must contrast strongly with the art behind them.
`;
  fullPrompt += `- CONSISTENCY: Ensure all elements share the same material and lighting source.
`;
  fullPrompt += `AVOID: watermarks, signatures, and placeholder or garbled text.`;
  return fullPrompt;
};
var processReferenceNotes = (referenceAssets) => {
  const referenceParts = [];
  referenceAssets.forEach((asset, index) => {
    let guidance = (asset.roleNote || "").trim();
    if (!guidance) {
      guidance = `PRIMARY CHARACTER/SUBJECT ANCHOR. Faithfully preserve the facial features, hairstyle, skin tone, clothing, and distinguishing aesthetic characteristics from Reference ${index + 1}.`;
    } else if (guidance.toLowerCase().includes("mannequin") || guidance.toLowerCase().includes("pose")) {
      guidance = `CRITICAL IDENTITY & POSE LOCK. Strictly replicate the facial structure, eye shape, body proportions, posture, and skin color from Reference ${index + 1}. Treat this reference as an immutable wireframe skeleton.`;
    } else if (guidance.toLowerCase().includes("style") || guidance.toLowerCase().includes("aesthetic")) {
      guidance = `STRICT AESTHETIC & STYLE SYNC. Match the exact rendering technique, line weight, color palette, lighting, and shading style from Reference ${index + 1}.`;
    } else if (guidance.toLowerCase().includes("look") || guidance.toLowerCase().includes("appearance") || guidance.toLowerCase().includes("clothes") || guidance.toLowerCase().includes("anchor") || guidance.toLowerCase().includes("identity")) {
      guidance = `IDENTITY & COSTUME ANCHOR. Use Reference ${index + 1} for character appearance, face, clothing, and features. Render the subject in the pose and composition described in the main prompt.`;
    }
    referenceParts.push({
      text: `Reference Image ${index + 1} Directives: ${guidance}`
    });
  });
  return referenceParts;
};
var buildClothesPrompt = (prompt, gameContext, styleSnippet, bgConfig, referenceAssets, safeZone, clothesParams) => {
  let fullPrompt = `CLOTHES DESIGN & ASSET SYNTHESIS.
`;
  if (clothesParams?.renderMode === "asset") {
    fullPrompt += `[STRICT NEGATIVE CONSTRAINT - MANDATORY]: ZERO BIOLOGICAL MATTER. Erase the character. NO face, NO eyes, NO skin, NO hair, NO hands, NO neck. The image MUST ONLY contain the clothing items.
`;
    fullPrompt += `OBJECTIVE: Render a HOLLOW GHOST OUTFIT as a 3D garment asset. The clothes must appear as if worn by an invisible void.
`;
  } else {
    fullPrompt += `OBJECTIVE: Render high-quality game assets.
`;
    fullPrompt += `[VISUAL INTEGRITY]: PRESERVE ALL CHARACTER FEATURES. Maintain skin color, facial structure, and hair identity exactly as seen in references.
`;
  }
  fullPrompt += `Match the provided game-art style.
`;
  fullPrompt += NO_TEXT_NEGATIVE;
  if (clothesParams?.renderMode !== "asset") fullPrompt += ANATOMY_NEGATIVE;
  fullPrompt += `SUBJECT: ${prompt}
`;
  fullPrompt += undeadAnatomyLine(prompt);
  if (clothesParams) {
    fullPrompt += `LAYOUT: ${clothesParams.layout === "spread" ? "Multi-view orthographic fashion sheet (Front/Back/Detail)." : "Single, centered view."}
`;
    if (clothesParams.lockPose) {
      fullPrompt += `
[STRICT POSE LOCK]: You MUST PRESERVE the exact body posture and stance shown in the main character reference. Do NOT alter the orientation.
`;
    }
    if (clothesParams.framing) {
      fullPrompt += getShotDistanceFramingDirective(clothesParams.framing);
    }
  }
  if (gameContext.setting || gameContext.tone) {
    fullPrompt += gameContextLine(gameContext, "WORLD CONTEXT");
  }
  if (styleSnippet) {
    fullPrompt += `[STYLE SNIPPET]: ${styleSnippet}
`;
  }
  if (bgConfig.mode === "transparent" || bgConfig.mode === "transparent_neo") {
    fullPrompt += `
BACKGROUND (overrides any environment in the subject): ` + flatKeyBackgroundLine(bgConfig);
  } else if (bgConfig.mode === "solid") {
    fullPrompt += `
[MANDATORY]: Render on a FLAT SOLID ${bgConfig.color} background.
`;
  } else if (bgConfig.mode === "prompt_only") {
    fullPrompt += `
BACKGROUND: ${bgConfig.promptFragment}
`;
  } else if (bgConfig.mode === "none") {
    fullPrompt += `
BACKGROUND: Entirely empty, minimalist, or pure white background with NO environmental detail.
`;
  } else if (bgConfig.mode === "scene") {
    fullPrompt += `
BACKGROUND: ${bgConfig.promptFragment || "Detailed environmental scene"}.
`;
  } else {
    fullPrompt += `
BACKGROUND: Balanced environmental complexity.
`;
  }
  if (safeZone?.enabled) {
    fullPrompt += `
COMPOSITION: Center the subject within the inner ${Math.round(safeZone.width)}% safe zone.
`;
  }
  const referenceParts = processReferenceNotes(referenceAssets);
  return { textPrompt: fullPrompt, referenceParts };
};
var buildChibiFragment = (config) => {
  if (!config.enabled) return "";
  let fragment = "CHIBI (SUPER-DEFORMED) STYLE: transform the whole body, not just enlarge the head on a normal body.\n";
  fragment += "1. PROPORTIONS (Most Important):\n";
  if (config.bodyRatio) {
    const ratioParts = config.bodyRatio.split(":");
    const ratioVal = ratioParts.length === 2 ? parseFloat(ratioParts[1]) : 2;
    fragment += `- Head-to-body ratio is exactly 1:${ratioVal}. Head is exactly ${Math.round(100 / ratioVal)}% of total height.
`;
  } else if (config.presetProportion && CHIBI_STYLE_CONFIG[config.presetProportion]) {
    fragment += `- ${CHIBI_STYLE_CONFIG[config.presetProportion].suffix}
`;
  } else {
    fragment += "- Head-to-body ratio: 1:2 to 1:4 max. Head is 50% or more of total height.\n";
  }
  fragment += "- Entire body MUST BE scaled down and simplified to match the head.\n";
  fragment += "- Limbs are short and stubby, NOT realistic length.\n";
  fragment += "\n2. BODY STRUCTURE:\n";
  fragment += "- Torso: very short, almost compressed.\n";
  if (config.bodyStyle === "geometric") {
    fragment += "- Arms/legs: geometric limb simplification, cylindrical arms/legs.\n";
  } else {
    fragment += "- Arms/legs: simplified, rounded (stubby proportions).\n";
  }
  fragment += "- Hands/feet: small, minimal detail. Chunky.\n";
  fragment += "- NO realistic anatomy or muscle structure whatsoever. Reject adult body proportions entirely.\n";
  fragment += "\n3. DETAIL LEVEL:\n";
  if (config.focus === "kawaii") {
    fragment += "- Kawaii aesthetic focus, extremely cute, flat colors, bold expressive features.\n";
  } else {
    fragment += "- Semi-realistic detailed chibi, professional texturing and shading, but still structurally super-deformed.\n";
  }
  fragment += "- Clothing and armor MUST be simplified.\n";
  fragment += "- Remove small intricate details; use clean shapes instead of realism.\n";
  fragment += "\n4. FACE STYLE:\n";
  if (config.headStyle === "moe") {
    fragment += "- Ultra-cute Moe face (if visible), huge expressive sparkly eyes.\n";
  } else {
    fragment += "- Large eyes, simplified features.\n";
  }
  fragment += "- Minimal nose/mouth.\n";
  fragment += "- Expression is simplified and can be exaggerated.\n";
  fragment += "- Respect facial visibility: If the character wears a closed helmet or mask in references, keep it closed and do not add visible eyes or an open face.\n";
  fragment += "\n5. KEEP FEATURES: wings, tails, horns, capes, quivers and weapons from the references stay clearly visible, scaled to the chibi body.\n";
  fragment += "6. MOUNTS & COMPANIONS: any mount or animal companion is also chibi (large head, short stubby body), never realistic.\n";
  return fragment;
};
var buildIllustrationPrompt = (basePrompt, gameContext, styleSnippet, bgConfig, referenceAssets, safeZone, continuityFlags, chibiProportion, chibiConfig, viewpoint, noCharacters, framing, characterTool) => {
  let fullPrompt = "";
  if (gameContext.setting || gameContext.tone || gameContext.visualConstraints) {
    fullPrompt += `GAME CONTEXT:
`;
    if (gameContext.setting) fullPrompt += `Setting: ${gameContext.setting}
`;
    if (gameContext.tone) fullPrompt += `Tone: ${gameContext.tone}
`;
    if (gameContext.visualConstraints) {
      fullPrompt += `Constraints: ${gameContext.visualConstraints}
`;
    }
    fullPrompt += `(Ensure the result strictly fits this setting and tone.)

`;
  }
  fullPrompt += `SUBJECT: ${basePrompt}
`;
  const characterLikely = noCharacters ? false : isCharacterPrompt(basePrompt);
  const mapLikely = isMapPrompt(basePrompt);
  const magicCircleLikely = isMagicCirclePrompt(basePrompt);
  if (noCharacters) {
    fullPrompt += `[STRICT NEGATIVE CONSTRAINT]: NO CHARACTERS. NO PEOPLE. NO CREATURES. NO ANIMALS. NO HUMANOIDS. The image MUST strictly be an environment, prop, object, or scene without any living subjects.
`;
  }
  if (viewpoint && viewpoint !== "none") {
    fullPrompt += `VIEWPOINT: ${viewpoint.replace("-", " ").toUpperCase()} perspective.
`;
    if (viewpoint === "top-down") fullPrompt += `- Camera is positioned directly above the subject looking straight down. Render as a 3D top-down perspective with visible depth and verticality.
`;
    else if (viewpoint === "high-angle") fullPrompt += `- Camera is positioned above the subject looking down at an angle.
`;
    else if (viewpoint === "low-angle") fullPrompt += `- Camera is positioned below the subject looking up, creating a sense of scale.
`;
    else if (viewpoint === "back") fullPrompt += `- Subject is seen from behind, facing away from the camera.
`;
    else if (viewpoint === "side") fullPrompt += `- Subject is seen from a side profile perspective.
`;
    else if (viewpoint === "three-quarter") fullPrompt += `- Subject is seen from a three-quarter angle.
`;
    else if (viewpoint === "isometric") fullPrompt += `- Subject is rendered in a 45-degree isometric perspective.
`;
    else if (viewpoint === "cinematic") fullPrompt += `- Use dramatic cinematic framing and wide-angle perspective.
`;
  }
  const detectedFraming = detectPromptFraming(basePrompt);
  let effectiveFraming = null;
  if (characterTool?.enabled) {
    effectiveFraming = framing || detectedFraming || "full_shot";
  } else if (detectedFraming) {
    effectiveFraming = detectedFraming;
  } else if (framing && framing !== "full_shot" && framing !== "full-body") {
    effectiveFraming = framing;
  }
  if (characterTool?.enabled) {
    if (characterTool.poseDescription && characterTool.poseDescription.trim()) {
      fullPrompt += `
[CHARACTER POSE & ACTION]: ${characterTool.poseDescription.trim()}
`;
    }
    if (characterTool.lookTarget) {
      fullPrompt += `
[EYE GAZE & LOOK DIRECTION]: The subject's eyes and head MUST look towards canvas target point (${characterTool.lookTarget.x.toFixed(1)}%, ${characterTool.lookTarget.y.toFixed(1)}%).
`;
    }
  }
  if (effectiveFraming && characterLikely) {
    fullPrompt += getShotDistanceFramingDirective(effectiveFraming);
  }
  if (/\b(hud|ui|user interface|in-game screenshot|game screenshot|gameplay screenshot)\b/i.test(basePrompt || "")) {
    fullPrompt += `GAME SCREENSHOT: draw the HUD / UI overlay described in the SUBJECT, with its text and icons. No watermarks or signatures.
`;
  } else {
    fullPrompt += NO_TEXT_NEGATIVE;
  }
  if (characterLikely) fullPrompt += ANATOMY_NEGATIVE;
  if (characterLikely) {
    if (chibiConfig?.enabled) {
      fullPrompt += buildChibiFragment(chibiConfig) + "\n";
    } else if (chibiProportion && CHIBI_STYLE_CONFIG[chibiProportion]) {
      fullPrompt += `ANATOMY GUIDELINE: ${CHIBI_STYLE_CONFIG[chibiProportion].suffix}
`;
    }
  }
  const effectiveStyle = resolveArtStyleSnippet(styleSnippet);
  if (effectiveStyle) {
    fullPrompt += `STYLE: ${effectiveStyle.replace(/^,\s*/, "")}
`;
    fullPrompt += `(Keep to this style; do not drift toward realism or generic defaults.)
`;
  } else {
    fullPrompt += `STYLE: Clean, neutral, high-quality digital art without additional stylistic flourishes.
`;
  }
  if (continuityFlags) {
    const activeFlags = Object.entries(continuityFlags).filter(([_, active]) => active);
    if (activeFlags.length > 0) {
      fullPrompt += `
STYLE CONTINUITY DIRECTIVES:
`;
      activeFlags.forEach(([key]) => {
        if (key === "Sharp Black Outlines") fullPrompt += `- Use bold, sharp black outlines for all subject edges.
`;
        else if (key === "Clean Cel-Shading") fullPrompt += `- Use clean, professional cel-shading with clear highlight/shadow separation.
`;
        else if (key === "Metallic Texture Sync") fullPrompt += `- Render all metallic surfaces with consistent high-reflectivity sheen.
`;
        else if (key === "Ambient Lighting Lock") fullPrompt += `- Maintain consistent ambient lighting from the top-right across all related assets.
`;
        else if (key === "Palette Adherence") fullPrompt += `- Strictly stick to the established character palette. No stray colors.
`;
        else if (key === "Viewpoint Continuity") fullPrompt += `- CRITICAL: Maintain exact eye-level camera perspective. Do NOT use high or low angles.
`;
        else if (key === "Background Isolation") fullPrompt += `- Ensure subject is clearly separated from background with distinct visual contrast.
`;
        else if (key === "Character Consistency" && characterLikely) fullPrompt += `- Adhere strictly to character design features across all requested formats.
`;
        else if (key === "Character Consistency" && !characterLikely) fullPrompt += `- Adhere strictly to the established visual design across all requested formats.
`;
        else if (key === "lockFace") fullPrompt += `- Keep the character's face and facial features identical to the reference.
`;
        else if (key === "lockCostume") fullPrompt += `- Keep the costume, armor and accessories identical to the reference.
`;
        else if (key === "lockPalette") fullPrompt += `- Keep the exact color palette of the reference.
`;
        else if (key === "lockSeed") {
        } else if (/\s/.test(key)) fullPrompt += `- ${key}
`;
      });
    }
  }
  if (referenceAssets.length > 0) {
    fullPrompt += `
REFERENCES:
`;
    if (characterLikely) {
      fullPrompt += `- Keep the character's face, hair, skin color, body type, outfit and all accessories (wings, tails, horns, weapons, capes) exactly as in the references; do not redesign or recolor.
`;
      fullPrompt += `- If the reference shows a closed helmet or mask, keep the face covered.
`;
    } else {
      fullPrompt += `- Keep the subject's design, details and colors exactly as in the references; do not redesign or recolor.
`;
    }
    fullPrompt += `- Use references only for design and style. Pose, framing and camera distance follow the SUBJECT, not the references.
`;
  }
  if (!characterLikely && (mapLikely || magicCircleLikely)) {
    fullPrompt += `
[STRICT CONSTRAINT]: Focus ONLY on the ${basePrompt}. DO NOT generate any characters, people, or creatures in the scene.
`;
  }
  fullPrompt += undeadAnatomyLine(basePrompt);
  if (safeZone && safeZone.enabled) {
    fullPrompt += `
COMPOSITION (IMPORTANT - ZOOM OUT): 
`;
    fullPrompt += `Compose the scene so that the MAIN SUBJECT is strictly contained within the CENTRAL ${Math.round(
      safeZone.width
    )}% width and ${Math.round(safeZone.height)}% height of the image.
`;
    fullPrompt += `The outer areas must be EXTENDED BACKGROUND filler.
`;
  }
  fullPrompt += `
BACKGROUND:
`;
  if (bgConfig.mode === "transparent" || bgConfig.mode === "transparent_neo") {
    fullPrompt += `(Overrides any environment in the subject.) ` + flatKeyBackgroundLine(bgConfig);
  } else if (bgConfig.mode === "solid") {
    if (bgConfig.gradientType === "linear") {
      fullPrompt += `Use a smooth linear gradient background: ${bgConfig.color} to ${bgConfig.secondaryColor || "#000000"}.
`;
    } else if (bgConfig.gradientType === "radial") {
      fullPrompt += `Use a smooth radial gradient background: radiating from ${bgConfig.color} at the center to ${bgConfig.secondaryColor || "#000000"} at the edges.
`;
    } else {
      fullPrompt += `Use a flat, solid background color: ${bgConfig.color}. No detailed scene, no gradients.
`;
    }
    if (bgConfig.promptFragment) {
      fullPrompt += `Background atmosphere hints: ${bgConfig.promptFragment}
`;
    }
  } else if (bgConfig.mode === "pattern" && bgConfig.patternType) {
    const type = bgConfig.patternType;
    fullPrompt += `Background Style: ${type.toUpperCase()} PATTERN.
`;
    if (bgConfig.promptFragment) {
      fullPrompt += `Pattern specifics: ${bgConfig.promptFragment}
`;
    }
  } else if (bgConfig.mode === "scene" && bgConfig.promptFragment) {
    fullPrompt += `Background specifics: ${bgConfig.promptFragment}
`;
  } else if (bgConfig.mode === "prompt_only") {
    fullPrompt += `[STRICT]: Only follow this specific background instruction: ${bgConfig.promptFragment || "Empty minimalist background"}.
`;
    fullPrompt += `Do NOT add environmental details not mentioned here.
`;
  } else if (bgConfig.mode === "none") {
    fullPrompt += `Make the background entirely empty, minimalist, or non-existent. NO environmental detail. Focus purely on the subject.
`;
  } else if (bgConfig.mode === "auto") {
    fullPrompt += `Background complexity: Balanced. Let AI decide based on prompt context.
`;
  } else {
    fullPrompt += `Background complexity: Balanced.
`;
  }
  if (!bgConfig.allowTransparency && bgConfig.mode !== "transparent" && bgConfig.mode !== "transparent_neo") {
    fullPrompt += `Ensure the background is fully opaque.
`;
  }
  const referenceParts = processReferenceNotes(referenceAssets);
  return { textPrompt: fullPrompt, referenceParts };
};
var buildExtractClothesPrompt = (gameContext, bgConfig) => {
  let bgInstruction = "";
  if (bgConfig.mode === "transparent" || bgConfig.mode === "transparent_neo") {
    bgInstruction = flatKeyBackgroundLine(bgConfig).trim();
  } else if (bgConfig.mode === "solid") {
    bgInstruction = `Render the result on a FLAT SOLID BACKGROUND of color ${bgConfig.color}.`;
  } else {
    bgInstruction = `Render the background as: ${bgConfig.promptFragment || "A clean, minimalist studio background"}.`;
  }
  return `[EXTRACTION TASK]: TOTAL ANATOMY REMOVAL.
1. ACTION (MANDATORY): Erase the entire character. Remove all skin, remove all hair, remove face, remove eyes, remove hands, remove biological features. 
2. PRESERVE (CRITICAL): ALL CLOTHING PIECES. You MUST keep the shirt, pants, boots, and armor as a complete OUTFIT SET. Do NOT leave just one item; keep the entire layered ensemble exactly as seen.
3. STRUCTURE: The clothes should retain their 3D shape and volume as if worn by an INVISIBLE GHOST MANNEQUIN.
4. BACKGROUND: ${bgInstruction}
${gameContextLine(gameContext, "Context")}${NO_TEXT_NEGATIVE}`;
};
var buildFramePrompt = (prompt, gameContext, styleSnippet, frameElements) => {
  return `TASK: Generate a card frame or UI border.
SUBJECT: ${prompt}
${gameContextLine(gameContext)}STYLE: ${styleSnippet}
ELEMENTS TO INCLUDE: ${frameElements.join(", ")}.
AVOID: watermarks, signatures, and any text not listed in the elements.`;
};
var buildBackgroundAssetPrompt = (prompt, gameContext, styleSnippet, bgPatternType) => {
  return `TASK: Generate a background asset.
SUBJECT: ${prompt}
PATTERN TYPE: ${bgPatternType}
${gameContextLine(gameContext)}STYLE: ${styleSnippet}
${NO_TEXT_NEGATIVE}AVOID: characters or creatures unless the subject asks for them.`;
};
var buildCardSuggestionsPrompt = (artPrompt, currentName) => {
  return `Based on this artwork description: "${artPrompt}" and current card name: "${currentName}", suggest 5 unique fantasy card names and 3 ability descriptions.
Return JSON format: { "names": ["...", "..."], "effects": ["...", "..."] }`;
};
var buildSpriteSheetPromptsPrompt = (globalPrompt, frameCount, gameContext) => {
  return `TASK: Suggest a sequence of ${frameCount} distinct character poses or variations for a sprite sheet.
CHARACTER DESCRIPTION: ${globalPrompt}
${gameContextLine(gameContext)}
Return a JSON object with:
- "poses": An array of ${frameCount} strings, each being a short, descriptive prompt for a single frame (e.g. "Standing idle, front view", "Swinging a sword, side view").
- "refinedGlobalPrompt": A slightly improved version of the character description for better AI consistency.`;
};
var buildPoseDescription = (poseData) => {
  if (!poseData.joints || poseData.joints.length === 0) return "";
  let description = "CRITICAL: SKELETAL POSE GUIDE (Normalized 0-100 Canvas Coordinates):\n";
  description += "The character's anatomy MUST be built exactly upon these spatial anchors. Do NOT deviate from these coordinates.\n";
  poseData.joints.forEach((j) => {
    description += `- ${j.name.toUpperCase()}: [X:${Math.round(j.x)}, Y:${Math.round(j.y)}]
`;
  });
  description += "\n[ANATOMICAL CONSTRAINTS]:\n";
  description += "- The character's head must be centered at the HEAD coordinate.\n";
  description += "- Limbs must connect logically (Shoulder -> Elbow -> Wrist) following the provided points.\n";
  description += "- The overall silhouette and posture MUST match the skeletal structure defined by these points.\n";
  description += "- This is a spatial requirement, not just a suggestion. Treat these points as a hard wireframe.";
  return description;
};
var buildPoseStudioPrompt = (basePrompt, gameContext, styleSnippet, bgConfig, referenceAssets, poseData, safeZone) => {
  const { textPrompt, referenceParts } = buildIllustrationPrompt(
    basePrompt,
    gameContext,
    styleSnippet,
    bgConfig,
    referenceAssets,
    safeZone
  );
  let fullPrompt = `POSE-DRIVEN CHARACTER GENERATION.
`;
  fullPrompt += buildPoseDescription(poseData) + "\n\n";
  fullPrompt += textPrompt;
  return { textPrompt: fullPrompt, referenceParts };
};
var buildMapGridPrompt = (userPrompt, gameContext, styleSnippet, config) => {
  let fullPrompt = `MAP GRID GENERATION TASK.
`;
  fullPrompt += `OBJECTIVE: Generate a clean 2D game map image. NO characters. NO UI. NO HUD. NO text. NO borders.
`;
  fullPrompt += `VIEW MODE: ${config.viewMode === "top-down" ? "Top-Down (Orthographic 2D)" : "Isometric (2.5D angled view)"}.
`;
  if (config.viewMode === "top-down") {
    fullPrompt += `- Flat orthographic projection.
`;
    fullPrompt += `- Consistent lighting.
`;
    fullPrompt += `- Shadow only under walls/decor.
`;
    fullPrompt += `- Tile-aligned decorations.
`;
  } else {
    fullPrompt += `- 45-degree diamond grid.
`;
    fullPrompt += `- Proper depth layering.
`;
    fullPrompt += `- Wall height extrusion.
`;
    fullPrompt += `- Soft directional shadow.
`;
    fullPrompt += `- Height-based occlusion.
`;
  }
  fullPrompt += `GRID CONFIGURATION: ${config.gridWidth}x${config.gridHeight} cells. Cell size: ${config.cellSize}px.
`;
  if (config.preset !== "custom") {
    const presetName = config.preset.replace("_", " ");
    fullPrompt += `ENVIRONMENT PRESET: ${presetName}.
`;
  }
  fullPrompt += `STYLE CONTROLS:
`;
  fullPrompt += `- Primary Floor Color: ${config.primaryColor}
`;
  fullPrompt += `- Secondary Accent Color: ${config.accentColor}
`;
  fullPrompt += `- Shadow Intensity: ${config.shadowIntensity}%
`;
  fullPrompt += `- Light Direction: ${config.lightDirection.replace("-", " ")}
`;
  fullPrompt += `- Detail Density: ${config.detailDensity}
`;
  fullPrompt += `- Decoration Level: ${config.decorationLevel}
`;
  fullPrompt += `
CORE DESCRIPTION: ${userPrompt || "A detailed game map"}
`;
  if (gameContext.setting || gameContext.tone) {
    fullPrompt += gameContextLine(gameContext, "NARRATIVE CONTEXT");
  }
  if (styleSnippet) {
    fullPrompt += `RENDER STYLE: ${styleSnippet}
`;
  }
  if (config.transparentBackground) {
    fullPrompt += `
BACKGROUND: Outside the map boundaries, use a perfectly flat solid white (#FFFFFF) background with no texture or shadow, so it can be cut out cleanly.
`;
  }
  fullPrompt += `
ONLY environment and decorations: no characters, UI, text, watermarks or signatures.`;
  return fullPrompt;
};
var buildPropsExtractionPrompt = (granularity = "standard", mergeSymmetrical = true, includeHeadBody = false) => {
  const counts = {
    minimal: "5 to 7 key macro items",
    standard: "8 to 10 distinct items",
    detailed: "12 to 16 detailed items (including trim, secondary clasps, straps, and accessories)"
  }[granularity] || "8 to 10 distinct items";
  return `You are an expert game art asset director and 2D/3D concept pipeline analyzer.
Carefully analyze the attached character / reference image and deconstruct it into its individual equipment, clothing, accessory, and weapon assets.

EXTRACTION GUIDELINES:
1. Extract exactly ${counts}.
2. Symmetrical items: ${mergeSymmetrical ? 'MERGE left and right pairs into a single prop entry (e.g., "Pair of Leather Boots", "Steel Gauntlets").' : "SEPARATE left and right items if they exhibit distinct asymmetrical features."}
3. Head & Anatomy: ${includeHeadBody ? "INCLUDE head, facial features, hairstyle, and body anatomy as distinct prop/anatomy items." : "EXCLUDE basic anatomy and facial features. Focus strictly on removable clothing, armor, belts, jewelry, weapons, footwear, and carried gear."}
4. For every extracted prop, provide:
   - "id": A clean snake_case identifier (e.g., "prop_01_rapier")
   - "name": Concise descriptive name (e.g., "Duelist's Ornate Rapier")
   - "category": One of ["weapon", "outerwear", "undergarment", "footwear", "accessory", "headgear", "anatomy", "fx"]
   - "visual_description": Precise physical description from the image (colors, materials, embroidery, weathering, metal type, gems)
   - "generation_ready_prompt": An isolated, self-contained text-to-image prompt to synthesize or model this exact single prop on an absolute clean flat white background (#FFFFFF) with high detail and zero characters attached.

OUTPUT FORMAT:
Respond with a clear character summary, followed by a valid JSON block enclosed in \`\`\`json:
{
  "character_summary": "Brief visual summary of character archetype, color palette, and style",
  "props": [
    {
      "id": "prop_01_...",
      "name": "...",
      "category": "...",
      "visual_description": "...",
      "generation_ready_prompt": "... isolated on flat white background (#FFFFFF), clean high contrast game asset, no characters, solo item"
    }
  ]
}

Also provide a clean, readable Markdown table summarizing all extracted props.`;
};

// src/mcp/manual.ts
var MCP_MANUAL = `MythicFrame MCP manual (read before generating)

REFERENCE IMAGES (most important rule)
- Every reference image goes in the \`images\` argument: an array of file paths, one entry per image. Absolute paths (D:/... or D:\\...) or data:image URIs.
- The name is exactly \`images\`. Do not use referenceImages, references, refs, imagePaths, attachments or any other name. Common wrong names are mapped to \`images\` with a warning; any other unknown argument is rejected and nothing is sent.
- Never only describe or name a reference in the prompt text ("use the attached character", "see Nav_Back.png"). A prompt that talks about a reference while \`images\` is empty is rejected before sending. If the prompt really needs no image, pass noReferences: true.
- Order matters: images[0] is the main subject. In the prompt, refer to them by position: "Image 1 is the character, image 2 is the pose to copy".
- The file must exist on this machine, or the call fails with "Image file not found".
- After every job, check the result line "References sent: N". N must equal the number of images you meant to send. If it is lower, the result is wrong: generate again with the right \`images\`.
- gif / animate with no \`images\` reuse the last references of the same projectId (the result says "reused"). Still pass them explicitly.
- mythic_bei_editor_action takes one image in \`image\` (singular). mythic_bei_chat takes the images to look at in \`images\`.

WHICH TOOL
- mythic_bei_generate: images and animations through the user's Gemini/ChatGPT browser session. mode: image (default), gif, animate, restyle, design, visualize. Use timeoutSeconds 600 for gif/animate.
- mythic_smart_generate: same, but picks the engine (BEI first, then the Gemini API key). engine 'prompt-only' returns the prompt without generating.
- prepare_* tools: build a prompt only. Pass their output to mythic_bei_generate with rawPrompt: true, plus the reference images in \`images\`.
- mythic_bei_chat: ask Gemini a question, optionally about images.
- mythic_bei_editor_action: local edits of one image (isolate, brush edit, recolor, cutout).
- mythic_status first. If the server is offline: mythic_launch_server. Restart only with mythic_restart_server (it refuses while jobs are running).

CHAT MODE (chatSessionMode)
- same_chat: the next variation of the same character or scene (default).
- new_chat: a different subject, after a refusal, a stale/duplicate result, or when the reported Chat ID is not the one you expected.
- Keep projectId the same while iterating on one subject; a new projectId always starts a new chat.

mythic_bei_generate ARGUMENTS (exact names and types; only prompt is required)
- prompt: string, REQUIRED, non-empty.
- images: string[] (file paths or data:image URIs). Default []. A single string is accepted and wrapped.
- noReferences: boolean. Default false. true = the prompt mentions images but none are meant to be sent.
- mode: "image" | "gif" | "animate" | "restyle" | "design" | "visualize". Default "image". animate needs images.
- chatSessionMode: "same_chat" | "new_chat" | "temporary_chat". Default "same_chat".
- projectId: string. Default: the caller's folder name.
- aspectRatio: string such as "1:1", "16:9", "9:16", "3:4". Default "1:1".
- resolution: string, e.g. "1K" | "2K" (images only). format: string as shown in Gemini's Format menu.
- quality: "standard" | "high" | "ultra_original". Default "ultra_original".
- rawPrompt: boolean. Default false (true for prepare_* output).
- target: "gemini" | "chatgpt". Default "gemini". accountSlot: number. preferredEmail: string.
- style: string. transparentBackground / cleanBackground: boolean. dispatchMode: "single" | "multi".
- timeoutSeconds: number. Default 480; use 600 for gif/animate.
- Every MythicFrame tool is strict: an unknown argument name, a wrong type ("0" instead of 0, "true" instead of true), a value outside an enum, or a missing required argument is an error and nothing is sent. Read the tool's inputSchema and use it exactly; never guess a name. mythic_smart_generate takes the same arguments plus engine: "auto" | "bei" | "gemini-api" | "prompt-only" and geminiApiKey: string.
- Arguments are a JSON object. Paths are plain strings; in JSON escape backslashes (D:\\\\art\\\\a.png) or use forward slashes (D:/art/a.png).

RESPONSE FORMAT
- Success: one text block, one "Label: value" line each. Lines to read: "Image saved to: <path> (<size> MB)", "Job ID:", "Mode:", "References sent: N", "Chat ID:", "Active Chat:", "Account: <email> (<tier>)". Lines starting with "WARNING:" come first and must be shown to the user.
- Error: isError: true and one text block "<tool name> failed: <reason>". Nothing was generated unless the reason says so. Fix the arguments and call again; do not retry the same arguments unchanged.

REPORT TO THE USER
- Saved file as a clickable link, its size in MB, mode, References sent, chat name and Chat ID, account email and tier.
- Failure reasons: reference_missing (re-send with \`images\`), not_new_chat / stale_result (retry with new_chat), presend_check_failed (read which check failed).
`;

// src/mcp/index.ts
import fs2 from "fs";
import path2 from "path";

// src/mcp/beiClient.ts
import fs from "fs";
import path from "path";
import os from "os";
import { spawn } from "child_process";
import http from "http";
var BRIDGE_PORT = Number(process.env.BEI_PORT) || 58925;
var WEB_PORT = Number(process.env.PORT) || 3488;
function resolveProjectRoot() {
  if (process.env.MYTHICFRAME_ROOT && fs.existsSync(process.env.MYTHICFRAME_ROOT)) {
    return path.resolve(process.env.MYTHICFRAME_ROOT);
  }
  const isMythicFrameDir = (dir) => {
    try {
      const pkgPath = path.join(dir, "package.json");
      if (fs.existsSync(pkgPath)) {
        const pkg = JSON.parse(fs.readFileSync(pkgPath, "utf8"));
        if (pkg.name === "mythicframe") return true;
      }
    } catch {
    }
    return fs.existsSync(path.join(dir, "package.json")) && fs.existsSync(path.join(dir, "src"));
  };
  let currentDir = process.cwd();
  for (let i = 0; i < 5; i++) {
    if (isMythicFrameDir(currentDir)) return currentDir;
    const parent = path.dirname(currentDir);
    if (parent === currentDir) break;
    currentDir = parent;
  }
  if (process.argv[1]) {
    let scriptDir = path.dirname(path.resolve(process.argv[1]));
    for (let i = 0; i < 5; i++) {
      if (isMythicFrameDir(scriptDir)) return scriptDir;
      const parent = path.dirname(scriptDir);
      if (parent === scriptDir) break;
      scriptDir = parent;
    }
  }
  return process.cwd();
}
var PROJECT_ROOT = resolveProjectRoot();
function resolveCallerProject() {
  let dir = process.cwd();
  for (let i = 0; i < 5; i++) {
    const file = path.join(dir, "mythic_project.json");
    if (fs.existsSync(file)) {
      try {
        const config = JSON.parse(fs.readFileSync(file, "utf8"));
        return { projectName: config?.projectName || path.basename(dir), configFile: file, config };
      } catch {
      }
    }
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return { projectName: path.basename(process.cwd()) || "Untitled Project" };
}
async function checkMythicStatus() {
  let bridgeRunning = false;
  let beiConnected = false;
  let tabs = [];
  let accounts = [];
  let activeJobsCount = 0;
  let network;
  let recurringIssues = [];
  let serverRunning = false;
  try {
    const res = await fetch(`http://127.0.0.1:${BRIDGE_PORT}/api/bei/status`, {
      signal: AbortSignal.timeout(2e3)
    });
    if (res.ok) {
      bridgeRunning = true;
      const data = await res.json();
      beiConnected = !!data.connected;
      tabs = data.tabs || [];
      accounts = data.accounts || [];
      activeJobsCount = data.activeJobsCount || 0;
      network = data.network;
      recurringIssues = Array.isArray(data.recurringIssues) ? data.recurringIssues : [];
    }
  } catch {
  }
  try {
    const res = await fetch(`http://localhost:${WEB_PORT}/api/bei/status`, {
      signal: AbortSignal.timeout(2e3)
    });
    if (res.ok) {
      serverRunning = true;
    }
  } catch {
  }
  let hasGeminiApiKey = false;
  try {
    const envLocal = path.join(PROJECT_ROOT, ".env.local");
    const envFile = path.join(PROJECT_ROOT, ".env");
    if (fs.existsSync(envLocal)) {
      const txt = fs.readFileSync(envLocal, "utf8");
      if (/GEMINI_API_KEY=\S+/.test(txt)) hasGeminiApiKey = true;
    }
    if (!hasGeminiApiKey && fs.existsSync(envFile)) {
      const txt = fs.readFileSync(envFile, "utf8");
      if (/GEMINI_API_KEY=\S+/.test(txt)) hasGeminiApiKey = true;
    }
    if (!hasGeminiApiKey && process.env.GEMINI_API_KEY) {
      hasGeminiApiKey = true;
    }
  } catch {
  }
  const availableEngines = ["prompt-only"];
  if (beiConnected && tabs.some((t) => t.target === "gemini" || t.target === "chatgpt")) {
    availableEngines.unshift("bei");
  }
  if (hasGeminiApiKey) {
    availableEngines.push("gemini-api");
  }
  const statusParts = [];
  if (serverRunning) {
    statusParts.push(`Server: Running on http://localhost:${WEB_PORT} (Bridge Port ${BRIDGE_PORT})`);
  } else if (bridgeRunning) {
    statusParts.push(`Server: bridge up on port ${BRIDGE_PORT}, but the web UI did not answer on http://localhost:${WEB_PORT}`);
  } else {
    statusParts.push(`Server: OFFLINE (use mythic_launch_server or npm run dev)`);
  }
  if (beiConnected) {
    const activeTab = tabs.find((t) => t.target === "gemini" || t.target === "chatgpt");
    const accountStr = activeTab?.email ? ` (${activeTab.email})` : "";
    statusParts.push(`BEI Extension: Connected with ${tabs.length} tab(s)${accountStr}`);
  } else {
    statusParts.push(`BEI Extension: Not connected (ensure Chrome extension is installed & Chrome tab open)`);
  }
  if (hasGeminiApiKey) {
    statusParts.push(`Gemini API Key: Configured in environment`);
  } else {
    statusParts.push(`Gemini API Key: Not configured (optional if using BEI)`);
  }
  return {
    network,
    recurringIssues,
    // The bridge lives in the same process as the web server, so either answering means it runs;
    // webServerReachable says whether the web UI itself answered on WEB_PORT.
    serverRunning: serverRunning || bridgeRunning,
    webServerReachable: serverRunning,
    serverUrl: `http://localhost:${WEB_PORT}`,
    bridgeRunning,
    bridgePort: BRIDGE_PORT,
    beiConnected,
    tabs,
    accounts,
    activeJobsCount,
    hasGeminiApiKey,
    availableEngines,
    summary: statusParts.join(" | ")
  };
}
async function controlMythicServer(action, allResultsBugged = false, reason = "") {
  const before = await checkMythicStatus();
  if (!before.serverRunning) {
    if (action === "stop") return { success: true, message: "MythicFrame server is already stopped." };
    return launchMythicServer();
  }
  let res;
  try {
    res = await postJson(`http://127.0.0.1:${BRIDGE_PORT}/api/bei/server/${action}`, { force: allResultsBugged === true, reason: reason || (allResultsBugged ? "all results bugged" : "requested by AI") }, BRIDGE_CALL_TIMEOUT_MS);
  } catch (e) {
    return { success: false, message: `Could not reach the server to ${action} it: ${e?.message || e}` };
  }
  let body = {};
  try {
    body = JSON.parse(res.body || "{}");
  } catch {
  }
  if (res.status === 409) {
    return { success: false, message: `Not ${action === "restart" ? "restarting" : "stopping"}: ${body.error || "jobs are still running"} Pending: ${(body.pendingJobs || []).join(", ")}` };
  }
  if (res.status !== 200 || !body.success) return { success: false, message: `Server refused to ${action}: HTTP ${res.status} ${res.body.slice(0, 200)}` };
  if (action === "stop") return { success: true, message: `MythicFrame server stopped${body.cancelledJobs?.length ? ` (cancelled ${body.cancelledJobs.length} job(s))` : ""}.` };
  await new Promise((r) => setTimeout(r, 1500));
  const start = Date.now();
  while (Date.now() - start < 45e3) {
    await new Promise((r) => setTimeout(r, 1e3));
    const st = await checkMythicStatus();
    if (st.serverRunning) return { success: true, message: `MythicFrame server restarted (${st.summary})${body.cancelledJobs?.length ? `; cancelled ${body.cancelledJobs.length} job(s)` : ""}.` };
  }
  return { success: false, message: "Server stopped but did not come back within 45s. Run mythic_launch_server." };
}
async function launchMythicServer() {
  const current = await checkMythicStatus();
  if (current.serverRunning) {
    return { success: true, message: `MythicFrame server is already running (${current.summary})` };
  }
  try {
    const isWindows = process.platform === "win32";
    const command = isWindows ? "cmd.exe" : "npm";
    const args = isWindows ? ["/c", "start", "/MIN", "npm.cmd", "run", "dev"] : ["run", "dev"];
    const devServer = spawn(command, args, {
      cwd: PROJECT_ROOT,
      detached: true,
      stdio: "ignore",
      windowsHide: false,
      env: { ...process.env, NODE_ENV: "development" }
    });
    devServer.unref();
    const start = Date.now();
    while (Date.now() - start < 3e4) {
      await new Promise((r) => setTimeout(r, 1e3));
      const checked = await checkMythicStatus();
      if (checked.serverRunning) {
        return {
          success: true,
          message: `Successfully launched MythicFrame server on http://localhost:${WEB_PORT} (Bridge Port: ${BRIDGE_PORT})`
        };
      }
    }
    return {
      success: false,
      message: `Started 'npm run dev' in ${PROJECT_ROOT}, but the server did not answer on http://localhost:${WEB_PORT} within 30s. Check that terminal window for errors, then run mythic_status.`
    };
  } catch (err) {
    return { success: false, message: `Failed to launch server: ${err.message}` };
  }
}
async function openBEITab(target = "gemini", accountSlot = 0) {
  try {
    const res = await fetch(`http://127.0.0.1:${BRIDGE_PORT}/api/bei/open-tab`, {
      signal: AbortSignal.timeout(BRIDGE_CALL_TIMEOUT_MS),
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ target, accountSlot, bringTabToFront: true })
    });
    if (!res.ok) {
      const errText = await res.text();
      return { success: false, message: `Failed to open tab: ${errText}` };
    }
    const data = await res.json();
    return { success: true, message: `Opened/focused ${target} tab in Chrome (Account slot ${accountSlot})` };
  } catch (err) {
    return { success: false, message: `Could not reach BEI Bridge: ${err.message}` };
  }
}
async function scanBEIAccounts() {
  try {
    const res = await fetch(`http://127.0.0.1:${BRIDGE_PORT}/api/bei/scan-accounts`, {
      signal: AbortSignal.timeout(BRIDGE_CALL_TIMEOUT_MS),
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({})
    });
    if (!res.ok) {
      const errText = await res.text();
      return { success: false, message: `Scan request failed: ${errText}` };
    }
    return { success: true, message: `Account auto-detection initiated in Chrome background.` };
  } catch (err) {
    return { success: false, message: `Could not reach BEI Bridge: ${err.message}` };
  }
}
async function setActiveBEITab(target = "gemini", accountSlot = 0) {
  try {
    const res = await fetch(`http://127.0.0.1:${BRIDGE_PORT}/api/bei/set-active-tab`, {
      signal: AbortSignal.timeout(BRIDGE_CALL_TIMEOUT_MS),
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ target, accountSlot })
    });
    if (!res.ok) {
      const errText = await res.text();
      return { success: false, message: `Failed to set active tab: ${errText}` };
    }
    const data = await res.json();
    return { success: true, message: `Active tab set successfully for ${target} slot ${accountSlot}`, tabId: data.tabId };
  } catch (err) {
    return { success: false, message: `Could not reach BEI Bridge: ${err.message}` };
  }
}
async function switchAndVerifyBEITab(target = "gemini", accountSlot = 0, tabId, bringTabToFront = false) {
  try {
    const res = await fetch(`http://127.0.0.1:${BRIDGE_PORT}/api/bei/switch-and-verify-tab`, {
      signal: AbortSignal.timeout(BRIDGE_CALL_TIMEOUT_MS * 3),
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ target, accountSlot, tabId, bringTabToFront })
    });
    if (!res.ok) {
      const errText = await res.text();
      return { success: false, message: `Failed to verify tab: ${errText}` };
    }
    const data = await res.json();
    return { success: true, message: `Tab verified successfully`, data };
  } catch (err) {
    return { success: false, message: `Could not reach BEI Bridge: ${err.message}` };
  }
}
async function fetchBEILibraryAssets(target = "gemini", accountSlot = 0, limit = 5) {
  try {
    const res = await fetch(`http://127.0.0.1:${BRIDGE_PORT}/api/bei/library`, {
      signal: AbortSignal.timeout(BRIDGE_CALL_TIMEOUT_MS * 3),
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ target, accountSlot, limit })
    });
    if (!res.ok) {
      const errText = await res.text();
      return { success: false, message: `Failed to fetch library assets: ${errText}` };
    }
    const data = await res.json();
    return { success: true, assets: data.assets || [], message: `Found ${(data.assets || []).length} assets in ${target} Library.` };
  } catch (err) {
    return { success: false, message: `Could not reach BEI Bridge: ${err.message}` };
  }
}
async function saveLibraryAssetToFile(assetUrl, prefix = "library") {
  try {
    const outDir = path.join(PROJECT_ROOT, "outputs", "bei");
    if (!fs.existsSync(outDir)) {
      fs.mkdirSync(outDir, { recursive: true });
    }
    let buffer;
    let extension = "jpg";
    if (assetUrl.startsWith("data:image/")) {
      const isPng = assetUrl.startsWith("data:image/png");
      const isWebp = assetUrl.startsWith("data:image/webp");
      extension = isPng ? "png" : isWebp ? "webp" : "jpg";
      const base64Data = assetUrl.replace(/^data:image\/\w+;base64,/, "");
      buffer = Buffer.from(base64Data, "base64");
    } else {
      const res = await fetch(assetUrl, { signal: AbortSignal.timeout(2e4) });
      if (!res.ok) return null;
      const arrBuf = await res.arrayBuffer();
      buffer = Buffer.from(arrBuf);
      const ct = res.headers.get("content-type") || "";
      if (ct.includes("png")) extension = "png";
      else if (ct.includes("webp")) extension = "webp";
    }
    if (buffer.length > 12 && buffer.toString("utf8", 0, 4) === "RIFF" && buffer.toString("utf8", 8, 12) === "WEBP") {
      extension = "webp";
    }
    const fileName = `${prefix}_${Date.now()}_${Math.random().toString(36).substring(2, 6)}.${extension}`;
    const filePath = path.join(outDir, fileName);
    fs.writeFileSync(filePath, buffer);
    const sizeMB = `${(buffer.length / (1024 * 1024)).toFixed(2)} MB`;
    const mimeSubtype = extension === "png" ? "png" : extension === "webp" ? "webp" : "jpeg";
    const base64 = `data:image/${mimeSubtype};base64,${buffer.toString("base64")}`;
    return { filePath, sizeMB, base64 };
  } catch (err) {
    console.warn("[MythicFrame BEI] Failed to save library asset to file:", err);
    return null;
  }
}
async function getMythicSettings() {
  try {
    const res = await fetch(`http://127.0.0.1:${BRIDGE_PORT}/api/bei/status`, {
      signal: AbortSignal.timeout(3e3)
    });
    if (!res.ok) {
      return { success: false, error: `MythicFrame bridge on port ${BRIDGE_PORT} answered with status ${res.status}` };
    }
    const statusData = await res.json();
    return {
      success: true,
      bridgeRunning: Boolean(statusData),
      bridgePort: BRIDGE_PORT,
      webPort: WEB_PORT,
      extensionVersion: statusData?.extensionVersion || null,
      connected: Boolean(statusData?.connected),
      accounts: statusData?.accounts || [],
      tabs: statusData?.tabs || [],
      activeJobsCount: statusData?.activeJobsCount || 0
    };
  } catch (err) {
    return {
      success: false,
      error: `Could not reach MythicFrame bridge on port ${BRIDGE_PORT}: ${err.message}`
    };
  }
}
var LAST_REFS_FILE = path.join(os.tmpdir(), "mythicframe_last_refs.json");
var LAST_REFS_TTL_MS = 12 * 60 * 60 * 1e3;
function readLastRefs() {
  try {
    return JSON.parse(fs.readFileSync(LAST_REFS_FILE, "utf8")) || {};
  } catch {
    return {};
  }
}
function rememberRefs(projectId, images) {
  const paths = images.filter((i) => typeof i === "string" && !i.startsWith("data:"));
  if (!paths.length) return;
  const all = readLastRefs();
  all[projectId] = { images: paths, at: Date.now() };
  try {
    fs.writeFileSync(LAST_REFS_FILE, JSON.stringify(all));
  } catch {
  }
}
function recallRefs(projectId) {
  const e = readLastRefs()[projectId];
  if (!e || Date.now() - e.at > LAST_REFS_TTL_MS) return [];
  return e.images.filter((p) => fs.existsSync(p));
}
function loadImagesAsDataUris(images) {
  return (images || []).map((img) => {
    if (typeof img !== "string" || !img) throw new Error("Image entries must be file paths or data URIs.");
    if (img.startsWith("data:image/")) return img;
    if (!fs.existsSync(img)) throw new Error(`Image file not found: ${img}`);
    const ext = path.extname(img).toLowerCase();
    const mime = ext === ".png" ? "image/png" : ext === ".webp" ? "image/webp" : ext === ".gif" ? "image/gif" : "image/jpeg";
    return `data:${mime};base64,${fs.readFileSync(img).toString("base64")}`;
  });
}
var BRIDGE_CALL_TIMEOUT_MS = 2e4;
function postJson(url, body, timeoutMs) {
  return new Promise((resolve, reject) => {
    const data = Buffer.from(JSON.stringify(body));
    const req = http.request(url, {
      method: "POST",
      headers: { "Content-Type": "application/json", "Content-Length": data.length }
    }, (res) => {
      const chunks = [];
      res.on("data", (c) => chunks.push(c));
      res.on("end", () => resolve({ status: res.statusCode || 0, body: Buffer.concat(chunks).toString("utf8") }));
      res.on("error", reject);
    });
    req.setTimeout(timeoutMs, () => req.destroy(new Error(`no reply from BEI bridge after ${Math.round(timeoutMs / 1e3)}s`)));
    req.on("error", reject);
    req.end(data);
  });
}
async function generateWithBEI(options) {
  const {
    prompt,
    aspectRatio = "1:1",
    target = "gemini",
    accountSlot = 0,
    preferredEmail,
    images = [],
    timeoutSeconds = 480,
    tabMode = "same_window_group",
    bringTabToFront = false,
    quality = "ultra_original",
    dispatchMode = "single",
    chatSessionMode = "same_chat",
    mode = "image"
  } = options;
  let projectId = options.projectId;
  let proEmails;
  try {
    const cfgPath = path.join(resolveProjectRoot(), "mythic_project.json");
    if (!projectId) projectId = resolveCallerProject().projectName;
    if (fs.existsSync(cfgPath)) {
      const cfg = JSON.parse(fs.readFileSync(cfgPath, "utf8"));
      if (Array.isArray(cfg?.proEmails)) proEmails = cfg.proEmails.filter((e) => typeof e === "string");
    }
  } catch {
  }
  let refImages = images || [];
  let referencesReused;
  const animated = mode === "gif" || mode === "animate";
  const projKey = projectId || "default";
  if (refImages.length) {
    rememberRefs(projKey, refImages);
  } else if (animated && options.reuseReferences !== false) {
    const prev = recallRefs(projKey);
    if (prev.length) {
      refImages = prev;
      referencesReused = prev;
      console.error(`[MythicFrame MCP] ${mode} job had no references; reusing the last ones for project '${projKey}': ${prev.join(", ")}`);
    } else if (mode === "animate") {
      throw new Error("mode 'animate' needs a reference image in `images` (the character to animate). None given and none remembered for this project.");
    }
  }
  const processedImages = loadImagesAsDataUris(refImages);
  const payload = {
    prompt,
    fullPrompt: prompt,
    aspectRatio,
    target,
    accountSlot,
    // Only a slot the caller chose is pinned; otherwise the extension's Pro-first picker decides.
    slotExplicit: options.accountSlot !== void 0 && !options.slotIsDefault,
    preferredEmail,
    preferredEmailIsDefault: options.emailIsDefault === true,
    images: processedImages,
    timeoutSeconds,
    tabMode,
    bringTabToFront,
    quality,
    dispatchMode,
    chatSessionMode,
    mode,
    cutout: options.cutout,
    resolution: options.resolution,
    format: options.format,
    projectId: projectId || "default",
    source: "mcp",
    proEmails
  };
  let result = null;
  try {
    const response = await postJson(`http://127.0.0.1:${BRIDGE_PORT}/api/bei/generate`, payload, (timeoutSeconds + 120) * 1e3);
    if (response.status < 200 || response.status >= 300) {
      let errorData = {};
      try {
        errorData = JSON.parse(response.body);
      } catch {
      }
      throw new Error(errorData.message || errorData.error || `BEI generation failed with status ${response.status}`);
    }
    result = JSON.parse(response.body);
    if (!result.success || !result.image) {
      throw new Error(result.error || "BEI bridge did not return a valid image.");
    }
  } catch (err) {
    console.warn(`[MythicFrame BEI] Generation error: ${err.message}`);
    const msg = String(err.message || err);
    const hint = /timed? ?out|no reply/i.test(msg) ? " The Gemini tab may still finish this image: check the tab before resending, do not resend automatically." : "";
    throw new Error(`BEI generation failed: ${msg}${hint}`);
  }
  if (!result || !result.image) {
    throw new Error("BEI generation failed to produce a valid image for this job.");
  }
  const outDir = path.join(PROJECT_ROOT, "outputs", "bei");
  if (!fs.existsSync(outDir)) {
    fs.mkdirSync(outDir, { recursive: true });
  }
  const base64Data = result.image.replace(/^data:[^;,]+;base64,/, "");
  let buffer = Buffer.from(base64Data, "base64");
  const isPng = result.image.startsWith("data:image/png");
  const isGif = buffer.length > 6 && buffer.toString("ascii", 0, 4) === "GIF8";
  const isMp4 = buffer.length > 12 && buffer.toString("ascii", 4, 8) === "ftyp";
  const isWebm = buffer.length > 4 && buffer.readUInt32BE(0) === 440786851;
  const isWebp = result.image.startsWith("data:image/webp") || buffer.length > 12 && buffer.toString("utf8", 0, 4) === "RIFF" && buffer.toString("utf8", 8, 12) === "WEBP";
  const extension = isGif ? "gif" : isMp4 ? "mp4" : isWebm ? "webm" : isPng ? "png" : isWebp ? "webp" : "jpg";
  const fileName = `bei_${Date.now()}_${Math.random().toString(36).substring(2, 6)}.${extension}`;
  const filePath = path.join(outDir, fileName);
  fs.writeFileSync(filePath, buffer);
  return {
    success: true,
    filePath,
    imageBase64: result.image,
    jobId: result.jobId,
    metadata: { ...result.metadata || {}, referencesSent: refImages.length, referencesReused }
  };
}
async function queryBEIText(options) {
  const {
    prompt,
    images = [],
    target = "gemini",
    accountSlot = 0,
    timeoutSeconds = 120
  } = options;
  const processedImages = loadImagesAsDataUris(images);
  const payload = {
    prompt,
    images: processedImages,
    target,
    accountSlot,
    timeoutSeconds
  };
  const response = await postJson(`http://127.0.0.1:${BRIDGE_PORT}/api/bei/text`, payload, (timeoutSeconds + 60) * 1e3);
  let result = {};
  try {
    result = JSON.parse(response.body);
  } catch {
  }
  if (response.status < 200 || response.status >= 300) {
    throw new Error(result.message || result.error || `BEI text query failed with status ${response.status}`);
  }
  if (!result.success || typeof result.text !== "string") {
    throw new Error(result.error || result.message || "BEI bridge did not return a valid text response.");
  }
  return {
    success: true,
    text: result.text,
    jobId: result.jobId
  };
}
async function executeBeiEditorAction(options) {
  const {
    action,
    prompt = "",
    images = [],
    coordinates,
    maskStrokes = [],
    hexColor = "",
    target = "gemini",
    accountSlot = 0,
    timeoutSeconds = 180
  } = options;
  const processedImages = loadImagesAsDataUris(images);
  const response = await postJson(`http://127.0.0.1:${BRIDGE_PORT}/api/bei/editor-action`, {
    action,
    prompt,
    images: processedImages,
    coordinates,
    maskStrokes,
    hexColor,
    target,
    accountSlot,
    timeoutSeconds
  }, (timeoutSeconds + 60) * 1e3);
  let result = {};
  try {
    result = JSON.parse(response.body);
  } catch {
  }
  if (response.status < 200 || response.status >= 300) {
    throw new Error(result.message || result.error || `BEI editor action failed with status ${response.status}`);
  }
  if (!result || !result.image) {
    throw new Error("BEI editor action failed to return a valid image.");
  }
  const outDir = path.join(PROJECT_ROOT, "outputs", "bei");
  if (!fs.existsSync(outDir)) {
    fs.mkdirSync(outDir, { recursive: true });
  }
  const base64Data = result.image.replace(/^data:image\/\w+;base64,/, "");
  const buffer = Buffer.from(base64Data, "base64");
  const isPng = result.image.startsWith("data:image/png");
  const isWebp = result.image.startsWith("data:image/webp");
  const extension = isPng ? "png" : isWebp ? "webp" : "jpg";
  const fileName = `bei_ed_${Date.now()}_${Math.random().toString(36).substring(2, 6)}.${extension}`;
  const filePath = path.join(outDir, fileName);
  fs.writeFileSync(filePath, buffer);
  return {
    success: true,
    filePath,
    imageBase64: result.image,
    jobId: result.jobId,
    metadata: result.metadata
  };
}

// src/mcp/index.ts
var mythicRoot = () => process.env.MYTHICFRAME_ROOT || (fs2.existsSync(path2.join(process.cwd(), "package.json")) ? process.cwd() : path2.resolve(path2.dirname(process.argv[1] || process.cwd()), ".."));
var MCP_VERSION = (() => {
  try {
    return JSON.parse(fs2.readFileSync(path2.join(mythicRoot(), "package.json"), "utf8")).version || "0.0.0";
  } catch {
    return "0.0.0";
  }
})();
var server = new Server(
  {
    name: "mythic-advanced-mcp",
    version: MCP_VERSION
  },
  {
    capabilities: {
      tools: {}
    },
    instructions: MCP_MANUAL
  }
);
var GEMINI_IMAGE_MODEL = "gemini-3.1-flash-image";
var SUPPORTED_ASPECT_RATIOS = ["1:1", "2:3", "3:2", "3:4", "4:3", "4:5", "5:4", "9:16", "16:9", "21:9"];
function validateAspectRatio(ratio) {
  const r = (ratio || "1:1").split(" ")[0].trim();
  if (!SUPPORTED_ASPECT_RATIOS.includes(r)) {
    throw new Error(`Unsupported aspectRatio '${ratio}'. Use one of: ${SUPPORTED_ASPECT_RATIOS.join(", ")}.`);
  }
  return r;
}
var formatPreparedImagePrompt = (promptStr, aspectRatio, note = "") => `IMAGE PROMPT READY (nothing generated yet).

To render it, call mythic_bei_generate (or mythic_smart_generate) with rawPrompt: true and aspectRatio: '${aspectRatio}'. Pass every reference image as a file path in 'images' (exact name).${note ? `
${note}` : ""}

---START PROMPT---
${promptStr}
---END PROMPT---`;
var executeImageGeneration = async (promptStr, aspectRatio = "1:1", toolName, apiKey) => {
  const effectiveKey = apiKey || process.env.GEMINI_API_KEY;
  if (!effectiveKey) {
    const status = await checkMythicStatus();
    if (status.beiConnected && status.tabs.some((t) => t.target === "gemini" || t.target === "chatgpt")) {
      const beiRes = await generateWithBEI({
        prompt: promptStr,
        aspectRatio,
        target: "gemini"
      });
      const formattedPath = beiRes.filePath.replace(/\\/g, "/");
      return `IMAGE GENERATED SUCCESSFULLY VIA BEI!

Agent, the image has been generated using Browser Extension Interface (BEI) with active Google Gemini session and saved here: ${beiRes.filePath}

Please embed this image for the user, AND provide a clickable markdown link [${path2.basename(beiRes.filePath)}](file:///${formattedPath}) so they can easily open it!`;
    }
    throw new Error(
      "Missing geminiApiKey and no active BEI browser session connected.\nOptions to generate:\n1. Pass 'geminiApiKey' or set GEMINI_API_KEY in .env.local (link: https://ai.google.dev/gemini-api/docs/api-key).\n2. Ensure MythicFrame is running (use 'mythic_launch_server') and open Google Gemini in Chrome with the BEI extension."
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
      method: "POST",
      headers: { "Content-Type": "application/json", "x-goog-api-key": effectiveKey },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(18e4)
    });
    if (!response.ok) {
      const errorText = await response.text();
      throw new Error(`Gemini API Error (${response.status}): ${errorText.slice(0, 500)}`);
    }
    const data = await response.json();
    const parts = data?.candidates?.[0]?.content?.parts || [];
    const imagePart = parts.find((p) => p?.inlineData?.data || p?.inline_data?.data);
    const inline = imagePart?.inlineData || imagePart?.inline_data;
    if (!inline?.data) {
      const textReply = parts.map((p) => p?.text).filter(Boolean).join(" ").slice(0, 300);
      throw new Error(`Gemini returned no image${textReply ? `: ${textReply}` : ""}`);
    }
    const mime = inline.mimeType || inline.mime_type || "image/png";
    const ext = mime.includes("jpeg") ? "jpg" : mime.includes("webp") ? "webp" : "png";
    const outDir = path2.join(mythicRoot(), "outputs");
    if (!fs2.existsSync(outDir)) fs2.mkdirSync(outDir, { recursive: true });
    const fileName = `${toolName}_${Date.now()}.${ext}`;
    const filePath = path2.join(outDir, fileName);
    fs2.writeFileSync(filePath, Buffer.from(inline.data, "base64"));
    return `IMAGE GENERATED SUCCESSFULLY!

Agent, the image has been generated with the Gemini API (${model}) and saved here: ${filePath}

Please embed this image for the user, AND provide a clickable markdown link [${fileName}](file:///${filePath.replace(/\\/g, "/")}) so they can easily open it!`;
  } catch (e) {
    throw new Error(`Failed to generate Gemini image: ${e.message}`);
  }
};
var formatTextInstruction = (promptStr) => {
  return `PROMPT OPTIMIZED SUCCESSFULLY!

AGENT INSTRUCTION: Now, use your internal LLM reasoning to directly answer the user using the following prompt.

---START PROMPT---
${promptStr}
---END PROMPT---`;
};
var defaultGameContext = { setting: "", tone: "" };
var defaultBgConfig = { mode: "auto", color: "#FFFFFF" };
function getProjectConfig() {
  const caller = resolveCallerProject();
  if (caller.config) return caller.config;
  const projectFile = path2.join(mythicRoot(), "mythic_project.json");
  if (fs2.existsSync(projectFile)) {
    try {
      return { ...JSON.parse(fs2.readFileSync(projectFile, "utf8")), projectName: caller.projectName };
    } catch (e) {
    }
  }
  return { projectName: caller.projectName, gameContext: defaultGameContext };
}
function getActiveGameContext() {
  const cfg = getProjectConfig();
  return cfg.gameContext || defaultGameContext;
}
function projectFilePath() {
  return resolveCallerProject().configFile || path2.join(process.cwd(), "mythic_project.json");
}
function readProjectFile(file) {
  if (!fs2.existsSync(file)) return {};
  const text = fs2.readFileSync(file, "utf8");
  try {
    return JSON.parse(text);
  } catch (e) {
    throw new Error(`${file} is not valid JSON (${e.message}). Fix or remove it before changing styles.`);
  }
}
function toBgMode(mode, fallback = "transparent") {
  const m = (mode || fallback).toLowerCase().replace(/\s+/g, "_").replace(/-/g, "_");
  if (m === "ai_decides" || m === "auto") return "auto";
  const allowed = ["solid", "scene", "none", "pattern", "transparent", "transparent_neo", "prompt_only", "auto"];
  return allowed.includes(m) ? m : fallback;
}
function resolveProjectArtStyle(styleInput) {
  const cfg = getProjectConfig();
  return resolveArtStyleSnippet(styleInput, cfg.activeArtStyle, cfg.projectName, cfg.customStyles);
}
var PREP = "Returns an image prompt only (nothing is generated); render it with mythic_bei_generate and rawPrompt: true.";
var ASPECT_DESC = "One of '1:1', '2:3', '3:2', '3:4', '4:3', '4:5', '5:4', '9:16', '16:9', '21:9'.";
var BG_MODES = ["transparent", "transparent_neo", "solid", "scene", "pattern", "none", "prompt_only", "auto"];
var FRAMINGS = ["extreme_close_up", "big_close_up", "close_up", "medium_close_up", "bust_shot", "medium_shot", "medium_long_shot", "three_quarter_shot", "american_shot", "full_shot", "long_shot", "extreme_long_shot", "very_wide_shot"];
function getToolList() {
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
            backgroundMode: { type: "string", enum: BG_MODES, description: "Background handling (default 'transparent' = flat white for cutout)" },
            backgroundColor: { type: "string", description: "Hex color when backgroundMode is 'solid', e.g. '#1A1A2E'" },
            chibiMode: { type: "boolean", description: "Enable chibi styling; chibiRatio picks the proportion" },
            chibiRatio: { type: "string", enum: ["1:1", "1:2", "1:4"], description: "'1:1' 2-head, '1:2' 3-head (default), '1:4' 4-head" },
            noCharacters: { type: "boolean", description: "Remove all people, creatures and animals (environments, props, icons)" },
            biologicalEraser: { type: "boolean", description: "Erase skin, face, hair and body: hollow 'ghost' equipment/clothing asset" }
          },
          required: ["prompt"]
        }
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
          required: ["prompt"]
        }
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
            aspectRatio: { type: "string", description: ASPECT_DESC }
          },
          required: ["prompt"]
        }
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
          required: ["prompt"]
        }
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
            aspectRatio: { type: "string", description: ASPECT_DESC }
          },
          required: ["prompt"]
        }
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
          required: ["prompt", "frameCount"]
        }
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
          required: ["prompt", "elements"]
        }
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
          required: ["prompt", "patternType"]
        }
      },
      {
        name: "prepare_extract_clothes_prompt",
        description: `${PREP} Removes the body from a character image and keeps only the outfit. Pass the character image in images when you call mythic_bei_generate.`,
        inputSchema: {
          type: "object",
          additionalProperties: false,
          properties: {
            backgroundMode: { type: "string", enum: BG_MODES, description: "Default 'transparent'" },
            backgroundColor: { type: "string", description: "Hex color when backgroundMode is 'solid'" }
          },
          required: []
        }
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
          required: ["artPrompt"]
        }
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
            backgroundColor: { type: "string" },
            chibiRatio: { type: "string", enum: ["1:1", "1:2", "1:4"] }
          },
          required: ["subjects", "variations"]
        }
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
            transparentBackground: { type: "boolean", description: "Isolate the subject on flat white for background removal" },
            cleanBackground: { type: "boolean", description: "Alias for transparentBackground" },
            chatSessionMode: { type: "string", enum: ["same_chat", "temporary_chat", "new_chat"], description: "You decide per job. 'same_chat': next variation of the same character/scene, reuses the thread (default). 'new_chat': a different subject, after a refusal, a stale result, or when the reported Chat ID is not the one you expect. References are always uploaded and confirmed in the chat the prompt is sent in; if the tab leaves that chat before send, the job fails without sending (no quota used)." },
            resolution: { type: "string", description: "Optional. Images only (not supported for GIF/animate). Value to pick in Gemini's Resolution menu (e.g. '1K' or '2K'). Checked before send." },
            format: { type: "string", description: "Optional. Value to pick in Gemini's Format menu (as shown there). Checked before send." },
            projectId: { type: "string", description: "Short label for the project or subject, e.g. 'harpy-sniper'. Keep it the same while iterating on one subject; use a new one for unrelated work, which always starts a new chat. Default: the caller's project folder name." },
            dispatchMode: { type: "string", enum: ["single", "multi"], description: "'multi' spreads batch work across idle accounts; default 'single'" },
            mode: { type: "string", enum: ["image", "gif", "animate", "restyle", "design", "visualize"], description: "'image' (default); 'gif' animated GIF; 'animate' animates the reference; 'restyle' re-renders the reference; 'design' graphic/layout; 'visualize' explanatory visual" },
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
            transparentBackground: { type: "boolean", description: "Isolate the subject on flat white for background removal" },
            cleanBackground: { type: "boolean", description: "Alias for transparentBackground" },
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
            timeoutSeconds: { type: "number", description: "BEI timeout (default 480)" }
          },
          required: ["prompt"]
        }
      },
      {
        name: "mythic_get_settings",
        description: "Shows the BEI bridge connection, extension version, active jobs, connected accounts and open AI tabs.",
        inputSchema: { type: "object", additionalProperties: false, properties: {}, required: [] }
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
      }
    ]
  };
}
server.setRequestHandler(ListToolsRequestSchema, async () => getToolList());
var IMAGE_ARG_ALIASES = [
  "referenceImages",
  "reference_images",
  "referenceImage",
  "reference_image",
  "references",
  "reference",
  "refImages",
  "ref_images",
  "refs",
  "imagePaths",
  "image_paths",
  "imageFiles",
  "image_files",
  "imageUrls",
  "attachments",
  "attachedImages",
  "inputImages",
  "input_images",
  "sourceImages",
  "files",
  "paths"
];
var LEGACY_ARG_ALIASES = { styleSnippet: "style" };
function schemaProblem(key, value, spec) {
  if (!spec || value === void 0 || value === null) return "";
  const t = spec.type;
  const kind = Array.isArray(value) ? "array" : typeof value;
  if (t === "number" && (kind !== "number" || !Number.isFinite(value))) return `'${key}' must be a number, got ${kind} ${JSON.stringify(value)}`;
  if (t === "string" && kind !== "string") return `'${key}' must be a string, got ${kind}`;
  if (t === "boolean" && kind !== "boolean") return `'${key}' must be true or false, got ${kind} ${JSON.stringify(value)}`;
  if (t === "array") {
    if (kind !== "array") return `'${key}' must be an array, got ${kind}`;
    const it = spec.items?.type;
    if (it === "string" && value.some((v) => typeof v !== "string")) return `every entry of '${key}' must be a string`;
  }
  if (t === "object" && kind !== "object") return `'${key}' must be an object, got ${kind}`;
  if (Array.isArray(spec.enum) && !spec.enum.includes(value)) return `'${key}' must be one of ${spec.enum.map((e) => JSON.stringify(e)).join(", ")}, got ${JSON.stringify(value)}`;
  return "";
}
function normalizeToolArgs(name, args) {
  const warnings = [];
  const tool = getToolList().tools.find((t) => t.name === name);
  const props = tool?.inputSchema?.properties || {};
  if ("images" in props) {
    const collected = [];
    const take = (v) => {
      if (typeof v === "string" && v.trim()) collected.push(v.trim());
      else if (Array.isArray(v)) v.forEach(take);
      else if (v && typeof v === "object" && typeof (v.path || v.file || v.url) === "string") collected.push(String(v.path || v.file || v.url));
    };
    take(args.images);
    for (const alias of IMAGE_ARG_ALIASES) {
      if (alias in args && !(alias in props)) {
        take(args[alias]);
        warnings.push(`WARNING: '${alias}' is not an argument; its value was moved to 'images'. Use 'images' next time.`);
        delete args[alias];
      }
    }
    if (!("image" in props) && "image" in args) {
      take(args.image);
      warnings.push(`WARNING: 'image' is not an argument of ${name}; its value was moved to 'images'. Use 'images' next time.`);
      delete args.image;
    }
    if (collected.length || args.images !== void 0) args.images = Array.from(new Set(collected));
  }
  if (!tool) return warnings;
  for (const [oldKey, newKey] of Object.entries(LEGACY_ARG_ALIASES)) {
    if (oldKey in args && !(oldKey in props) && newKey in props) {
      if (args[newKey] === void 0) args[newKey] = args[oldKey];
      warnings.push(`WARNING: '${oldKey}' is an old name; use '${newKey}'.`);
      delete args[oldKey];
    }
  }
  const problems = [];
  const unknown = Object.keys(args).filter((k) => !(k in props));
  if (unknown.length) problems.push(`unknown argument(s): ${unknown.join(", ")}`);
  for (const req of tool.inputSchema?.required || []) {
    const v = args[req];
    if (v === void 0 || v === null || typeof v === "string" && !v.trim()) problems.push(`'${req}' is required`);
  }
  for (const [k, v] of Object.entries(args)) {
    const p = schemaProblem(k, v, props[k]);
    if (p) problems.push(p);
  }
  if (problems.length) {
    const valid = Object.entries(props).map(
      ([k, spec]) => `${k}${(tool.inputSchema?.required || []).includes(k) ? " (required)" : ""}: ${Array.isArray(spec?.enum) ? spec.enum.map((e) => JSON.stringify(e)).join("|") : spec?.type === "array" ? `${spec.items?.type || "any"}[]` : spec?.type || "any"}`
    ).join("; ");
    throw new Error(`Invalid arguments for ${name}: ${problems.join("; ")}. Nothing was sent. Valid arguments: ${valid || "none"}.${"images" in props ? " Reference images go in 'images' (array of file paths)." : ""} Call mythic_help for the manual.`);
  }
  return warnings;
}
function withWarnings(result, warnings) {
  if (!warnings.length || !result?.content?.[0] || typeof result.content[0].text !== "string") return result;
  result.content[0].text = `${warnings.join("\n")}

${result.content[0].text}`;
  return result;
}
var REFERENCE_MENTION = /\b(attached|attachment|reference(?:d)? (?:image|picture|photo|sheet|art)|ref(?:erence)? image|uploaded (?:image|picture|photo)|provided (?:image|picture|photo)|this (?:image|picture|photo|character)|the (?:image|picture|photo) (?:above|below|provided|attached)|image\s*[#]?\d)\b|\.(?:png|jpe?g|webp|gif)\b/i;
function assertReferencesPresent(args) {
  if (args.noReferences === true) return;
  const images = Array.isArray(args.images) ? args.images : [];
  if (images.length) return;
  const prompt = typeof args.prompt === "string" ? args.prompt : "";
  const m = prompt.match(REFERENCE_MENTION);
  if (m) {
    throw new Error(`The prompt mentions a reference ("${m[0]}") but 'images' is empty, so Gemini would get no image. Nothing was sent. Pass the file paths in 'images', or set noReferences: true if no image is meant.`);
  }
}
var TOOL_ALIASES = {
  launch_web_ui: "mythic_launch_server",
  batch_studio_generate: "mythic_batch_generate"
};
var CHIBI_BY_RATIO = { "1:1": "micro_2h", "1:2": "chibi_3h", "1:4": "deformed_4h" };
var BIOLOGICAL_ERASER_LINE = `
BIOLOGICAL ERASER: no body at all. No face, eyes, skin, hair, hands or neck; render the equipment or clothing as a hollow ghost asset.
`;
var fileSizeLabel = (filePath) => {
  try {
    return `${(fs2.statSync(filePath).size / (1024 * 1024)).toFixed(2)} MB`;
  } catch {
    return "unknown size";
  }
};
function buildGenerationPrompt(args) {
  const wantTransparent = Boolean(args.transparentBackground || args.cleanBackground);
  const genMode = args.mode || "image";
  if (args.rawPrompt) return { prompt: args.prompt, wantTransparent, genMode };
  const activeContext = getActiveGameContext();
  const effectiveStyle = resolveProjectArtStyle(args.style);
  const bgConfig = wantTransparent ? { mode: "transparent", color: "#FFFFFF", allowTransparency: true } : defaultBgConfig;
  const MODE_PREFIX = {
    gif: "Create an animated GIF: ",
    animate: "Animate this image as a short looping GIF: ",
    restyle: "Restyle this image: ",
    design: "Create a design: ",
    visualize: "Visualize: "
  };
  let prompt = args.prompt;
  if (genMode !== "image") {
    prompt = (MODE_PREFIX[genMode] || "") + args.prompt;
    if (effectiveStyle) prompt += `
Style: ${effectiveStyle.replace(/^,\s*/, "")}`;
  } else if (!args.prompt.includes("SUBJECT:")) {
    prompt = buildIllustrationPrompt(args.prompt, activeContext, effectiveStyle, bgConfig, []).textPrompt;
  } else if (effectiveStyle && !args.prompt.includes("STYLE:")) {
    prompt += `
STYLE: ${effectiveStyle.replace(/^,\s*/, "")}
`;
  }
  if (wantTransparent && args.prompt.includes("SUBJECT:")) {
    prompt += `
BACKGROUND: isolate the subject on a perfectly flat white (#FFFFFF) background, no shadows, gradients or scenery.
`;
  }
  return { prompt, wantTransparent, genMode };
}
async function runBEIGeneration(args, prompt, wantTransparent, genMode) {
  const projectConfig = getProjectConfig();
  const beiRes = await generateWithBEI({
    prompt,
    aspectRatio: validateAspectRatio(args.aspectRatio),
    target: args.target || "gemini",
    accountSlot: args.accountSlot !== void 0 ? args.accountSlot : projectConfig.preferredSlot,
    preferredEmail: args.preferredEmail || projectConfig.preferredEmail,
    slotIsDefault: args.accountSlot === void 0,
    emailIsDefault: !args.preferredEmail,
    images: args.images || [],
    quality: args.quality || "ultra_original",
    dispatchMode: args.dispatchMode || "single",
    chatSessionMode: args.chatSessionMode || "same_chat",
    resolution: typeof args.resolution === "string" ? args.resolution : void 0,
    format: typeof args.format === "string" ? args.format : void 0,
    projectId: typeof args.projectId === "string" && args.projectId.trim() ? args.projectId.trim().slice(0, 100) : void 0,
    mode: genMode,
    timeoutSeconds: args.timeoutSeconds || 480,
    // Only explicit cutout requests get the extension's Character Cutout directive.
    cutout: wantTransparent
  });
  const formattedPath = beiRes.filePath.replace(/\\/g, "/");
  const fileName = path2.basename(beiRes.filePath);
  const meta = beiRes.metadata || {};
  const lines = [
    `IMAGE GENERATED SUCCESSFULLY VIA BEI!`,
    `Image saved to: ${beiRes.filePath} (${fileSizeLabel(beiRes.filePath)})`,
    `Job ID: ${beiRes.jobId}`,
    `Mode: ${genMode}`,
    meta.chatName ? `Active Chat: ${meta.chatName}` : "",
    meta.referencesSent !== void 0 ? `References sent: ${meta.referencesSent}${meta.referencesReused ? ` (reused from the last job of this project: ${meta.referencesReused.join(", ")})` : ""}` : "",
    meta.chatId ? `Chat ID: ${meta.chatId}` : "",
    meta.email ? `Account: ${meta.email}${meta.tier ? ` (${meta.tier})` : ""}` : "",
    `Quality: ${args.quality || "ultra_original"}`,
    `Aspect Ratio: ${validateAspectRatio(args.aspectRatio)}`,
    wantTransparent ? "Background: isolated on flat white for cutout" : "",
    "",
    `Please embed this image for the user, AND provide a clickable markdown link [${fileName}](file:///${formattedPath}) so they can easily open it!`
  ];
  return { content: [{ type: "text", text: lines.filter((l, i) => l !== "" || i === lines.length - 2).join("\n") }] };
}
server.setRequestHandler(CallToolRequestSchema, async (request) => {
  try {
    const args = request.params.arguments || {};
    const name = TOOL_ALIASES[request.params.name] || request.params.name;
    const argWarnings = normalizeToolArgs(name, args);
    if (name === "mythic_help") {
      return { content: [{ type: "text", text: MCP_MANUAL }] };
    }
    if (name.startsWith("prepare_")) {
      if (name !== "prepare_extract_clothes_prompt" && name !== "prepare_card_suggestions_prompt" && (typeof args.prompt !== "string" || !args.prompt.trim())) {
        throw new Error("'prompt' is required.");
      }
      const activeContext = getActiveGameContext();
      const style = () => resolveProjectArtStyle(args.style || args.styleSnippet);
      let result = "";
      let aspectRatio = "1:1";
      let note = "";
      if (name === "prepare_illustration_prompt") {
        const bgConfig = { mode: toBgMode(args.backgroundMode), color: args.backgroundColor || "#FFFFFF" };
        const mappedChibiProportion = args.chibiMode ? CHIBI_BY_RATIO[args.chibiRatio] || "chibi_3h" : void 0;
        const characterTool = args.characterPose ? { enabled: true, poseDescription: args.characterPose, lookTarget: null } : void 0;
        let promptToBuild = args.prompt;
        if (args.expression) promptToBuild += ` with a ${args.expression} facial expression`;
        if (typeof args.lookTarget === "string" && args.lookTarget.trim()) promptToBuild += `, looking ${args.lookTarget.trim()}`;
        result = buildIllustrationPrompt(
          promptToBuild,
          activeContext,
          style(),
          bgConfig,
          [],
          void 0,
          void 0,
          mappedChibiProportion,
          void 0,
          args.viewpoint,
          args.noCharacters,
          args.framing,
          characterTool
        ).textPrompt;
        if (args.biologicalEraser) result += BIOLOGICAL_ERASER_LINE;
        aspectRatio = validateAspectRatio(args.aspectRatio);
        if (bgConfig.mode === "transparent") note = "It targets a flat white cutout background: also pass transparentBackground: true.";
      } else if (name === "prepare_ui_reimagine_prompt") {
        result = buildUIReimaginePrompt(args.prompt, activeContext, style(), Boolean(args.changeBackground), args.uiMood, void 0, void 0, args.uiArchetype, args.uiMaterial, Boolean(args.lockPositions));
        aspectRatio = validateAspectRatio(args.aspectRatio || "16:9");
        note = "Pass the UI screenshot in images.";
      } else if (name === "prepare_clothes_prompt") {
        const clothesParams = {
          renderMode: args.renderMode === "asset" ? "asset" : "model",
          layout: args.layout === "spread" ? "spread" : "assembled",
          lockPose: args.lockPose ?? true,
          framing: args.framing || "full_shot"
        };
        const bgConfig = { mode: toBgMode(args.backgroundMode), color: "#FFFFFF" };
        result = buildClothesPrompt(args.prompt, activeContext, style(), bgConfig, [], void 0, clothesParams).textPrompt;
        aspectRatio = validateAspectRatio(args.aspectRatio);
      } else if (name === "prepare_map_grid_prompt") {
        const clamp = (n, d) => Math.min(64, Math.max(1, Math.round(Number(n) || d)));
        const mapConfig = {
          enabled: true,
          viewMode: args.viewMode === "top-down" ? "top-down" : "isometric",
          preset: "custom",
          gridWidth: clamp(args.gridWidth, 10),
          gridHeight: clamp(args.gridHeight, 10),
          cellSize: 64,
          primaryColor: args.primaryColor || "#4CAF50",
          accentColor: "#388E3C",
          shadowIntensity: 50,
          lightDirection: "top-left",
          detailDensity: "medium",
          decorationLevel: "medium",
          transparentBackground: true
        };
        result = buildMapGridPrompt(args.prompt, activeContext, style(), mapConfig);
        aspectRatio = validateAspectRatio(args.aspectRatio || "16:9");
      } else if (name === "prepare_pose_studio_prompt") {
        const joints = Array.isArray(args.joints) ? args.joints.filter((j) => j && typeof j.name === "string" && isFinite(j.x) && isFinite(j.y)).map((j) => ({ name: j.name, x: Math.min(100, Math.max(0, Number(j.x))), y: Math.min(100, Math.max(0, Number(j.y))) })) : [];
        const bgConfig = { mode: toBgMode(args.backgroundMode), color: "#FFFFFF" };
        result = buildPoseStudioPrompt(args.prompt, activeContext, style(), bgConfig, [], { joints }).textPrompt;
        aspectRatio = validateAspectRatio(args.aspectRatio);
      } else if (name === "prepare_frame_prompt") {
        if (!Array.isArray(args.elements)) throw new Error("'elements' must be an array of strings.");
        result = buildFramePrompt(args.prompt, activeContext, style(), args.elements);
        aspectRatio = validateAspectRatio(args.aspectRatio || "2:3");
      } else if (name === "prepare_background_asset_prompt") {
        result = buildBackgroundAssetPrompt(args.prompt, activeContext, style(), args.patternType || "scene");
        aspectRatio = validateAspectRatio(args.aspectRatio || "16:9");
      } else if (name === "prepare_extract_clothes_prompt") {
        const bg = { mode: toBgMode(args.backgroundMode), color: args.backgroundColor || "#FFFFFF" };
        result = buildExtractClothesPrompt(activeContext, bg);
        note = "Pass the character image in images.";
      } else if (name === "prepare_sprite_sheet_prompts") {
        const frameCount = Math.round(Number(args.frameCount));
        if (!(frameCount >= 1 && frameCount <= 32)) throw new Error("'frameCount' must be between 1 and 32.");
        return { content: [{ type: "text", text: formatTextInstruction(buildSpriteSheetPromptsPrompt(args.prompt, frameCount, activeContext)) }] };
      } else if (name === "prepare_card_suggestions_prompt") {
        if (typeof args.artPrompt !== "string" || !args.artPrompt.trim()) throw new Error("'artPrompt' is required.");
        return { content: [{ type: "text", text: formatTextInstruction(buildCardSuggestionsPrompt(args.artPrompt, args.currentName || "New Card")) }] };
      } else {
        throw new Error(`Unknown tool: ${request.params.name}`);
      }
      return { content: [{ type: "text", text: formatPreparedImagePrompt(result, aspectRatio, note) }] };
    }
    if (name === "mythic_batch_generate") {
      const subjects = Array.isArray(args.subjects) ? args.subjects.filter((x) => typeof x === "string" && x.trim()) : [];
      const variations = Array.isArray(args.variations) ? args.variations.filter((x) => typeof x === "string" && x.trim()) : [];
      if (subjects.length === 0 || variations.length === 0) throw new Error("'subjects' and 'variations' must be non-empty string arrays.");
      if (subjects.length * variations.length > 20) throw new Error(`That is ${subjects.length * variations.length} images; the limit is 20 per call.`);
      const ratio = validateAspectRatio(args.aspectRatio);
      const bgConfig = { mode: toBgMode(args.backgroundMode), color: args.backgroundColor || "#FFFFFF" };
      const outDir = path2.join(mythicRoot(), "outputs", "batch");
      if (!fs2.existsSync(outDir)) fs2.mkdirSync(outDir, { recursive: true });
      const [rw, rh] = ratio.split(":").map(Number);
      const width = rw >= rh ? 1024 : Math.round(1024 * rw / rh);
      const height = rh >= rw ? 1024 : Math.round(1024 * rh / rw);
      const activeContext = getActiveGameContext();
      const effectiveStyle = resolveProjectArtStyle(args.style);
      let resultsLog = `BATCH GENERATION (pollinations.ai) COMPLETE

`;
      for (const subject of subjects) {
        for (const variation of variations) {
          const v = variation.toLowerCase().trim().replace(/[\s-]+/g, "_");
          const isChibi = v === "chibi";
          const legacy = { full_body: "full_shot", waist_up: "medium_shot", bust: "bust_shot", head_only: "close_up" };
          const framing = isChibi ? void 0 : legacy[v] || (FRAMINGS.includes(v) ? v : void 0);
          const chibiProportion = isChibi ? CHIBI_BY_RATIO[args.chibiRatio] || "chibi_3h" : void 0;
          const promptStr = buildIllustrationPrompt(
            subject,
            activeContext,
            effectiveStyle,
            bgConfig,
            [],
            void 0,
            void 0,
            chibiProportion,
            void 0,
            void 0,
            false,
            framing,
            framing ? { enabled: true } : void 0
          ).textPrompt;
          const url = `https://image.pollinations.ai/prompt/${encodeURIComponent(promptStr)}?width=${width}&height=${height}&nologo=true&enhance=false`;
          const cleanSubject = subject.replace(/[^a-z0-9]/gi, "_").substring(0, 20);
          try {
            const response = await fetch(url, { signal: AbortSignal.timeout(12e4) });
            const contentType = response.headers.get("content-type") || "";
            if (!response.ok || !contentType.startsWith("image/")) {
              throw new Error(`HTTP ${response.status}${contentType ? ` (${contentType})` : ""}`);
            }
            const ext = contentType.includes("png") ? "png" : contentType.includes("webp") ? "webp" : "jpg";
            const filePath = path2.join(outDir, `batch_${cleanSubject}_${v}_${Date.now()}.${ext}`);
            fs2.writeFileSync(filePath, Buffer.from(await response.arrayBuffer()));
            resultsLog += `[SUCCESS] ${subject} (${variation}) -> [${path2.basename(filePath)}](file:///${filePath.replace(/\\/g, "/")})
`;
          } catch (e) {
            resultsLog += `[FAILED] ${subject} (${variation}) -> ${e.message}
`;
          }
        }
      }
      return { content: [{ type: "text", text: resultsLog }] };
    } else if (name === "mythic_status") {
      const status = await checkMythicStatus();
      const accountsList = status.accounts && status.accounts.length > 0 ? status.accounts.map((a) => `\u2022 Slot ${a.slot}: ${a.email || "Google Account"}`).join("\n") : "\u2022 No accounts discovered yet in Chrome";
      const tabsList = status.tabs && status.tabs.length > 0 ? status.tabs.map((t) => `\u2022 Tab #${t.tabId} (${t.target}): ${t.title || t.url} [${t.email || "Active"}]`).join("\n") : "\u2022 No active Gemini/ChatGPT tabs open in Chrome";
      const webLine = status.webServerReachable ? `ONLINE (${status.serverUrl})` : status.bridgeRunning ? `NOT ANSWERING on ${status.serverUrl} (the bridge is up, so generation still works)` : `OFFLINE (use 'mythic_launch_server')`;
      const responseText = `MYTHICFRAME ENGINE STATUS (v${MCP_VERSION})

Web Server: ${webLine}
BEI Extension Bridge: ${status.bridgeRunning ? `ONLINE (Port ${status.bridgePort})` : `OFFLINE`}
BEI Extension Client: ${status.beiConnected ? `CONNECTED` : `NOT CONNECTED (open Chrome with the extension)`}
Gemini API Key: ${status.hasGeminiApiKey ? `CONFIGURED` : `NOT CONFIGURED (optional with BEI)`}
Available Generation Engines: ${status.availableEngines.join(", ") || "none"}

Discovered Accounts:
${accountsList}

Discovered Tabs:
${tabsList}

Internet: ${status.network && status.network.online === false ? `UNREACHABLE - ask the user to fix their connection` : `OK`}
` + (status.recurringIssues && status.recurringIssues.length ? `
Recurring issues (24h) - propose a fix to the user:
${status.recurringIssues.map((i) => `- ${i}`).join("\n")}

` : "") + `Summary: ${status.summary}`;
      return { content: [{ type: "text", text: responseText }] };
    } else if (name === "mythic_launch_server") {
      const res = await launchMythicServer();
      return { content: [{ type: "text", text: res.message }], isError: !res.success };
    } else if (name === "mythic_restart_server") {
      const res = await controlMythicServer(args.action === "stop" ? "stop" : "restart", args.allResultsBugged === true, typeof args.reason === "string" ? args.reason : "");
      return { content: [{ type: "text", text: res.message }], isError: !res.success };
    } else if (name === "mythic_open_tab") {
      const res = await openBEITab(args.target || "gemini", args.accountSlot ?? 0);
      return { content: [{ type: "text", text: res.message }], isError: !res.success };
    } else if (name === "mythic_scan_accounts") {
      const res = await scanBEIAccounts();
      return { content: [{ type: "text", text: res.message }], isError: !res.success };
    } else if (name === "mythic_set_active_tab") {
      const res = await setActiveBEITab(args.target || "gemini", args.accountSlot ?? 0);
      return { content: [{ type: "text", text: res.message }], isError: !res.success };
    } else if (name === "mythic_switch_and_verify_tab") {
      const target = args.target || "gemini";
      const slot = args.accountSlot ?? 0;
      const res = await switchAndVerifyBEITab(target, slot, args.tabId, Boolean(args.bringTabToFront));
      if (!res.success) {
        return { content: [{ type: "text", text: `Tab verification failed: ${res.message}` }], isError: true };
      }
      const data = res.data || {};
      let imgSection = "";
      if (data.hasImage && data.image) {
        const harvested = data.image;
        const imgPayload = harvested.base64 || harvested.highResUrl || harvested.src;
        if (imgPayload) {
          const saved = await saveLibraryAssetToFile(imgPayload, "harvested_tab");
          if (saved) {
            const formattedPath = saved.filePath.replace(/\\/g, "/");
            const fileName = path2.basename(saved.filePath);
            imgSection = `

HARVESTED IMAGE SAVED TO DISK:
- File: ${saved.filePath} (${saved.sizeMB})
- Link: [${fileName}](file:///${formattedPath})
`;
          }
        }
      }
      return {
        content: [{
          type: "text",
          text: `TAB SWITCHED & VERIFIED:
- Target: ${data.target || target} (Slot ${slot})
- Tab ID: ${data.tabId}
- Title: ${data.title || "N/A"}
- URL: ${data.url || "N/A"}
- Is Generating: ${data.isGenerating ? "YES (In Progress)" : "NO"}
- Has Rendered Image: ${data.hasImage ? "YES" : "NO"}${imgSection}`
        }]
      };
    } else if (name === "mythic_fetch_library_assets") {
      const target = args.target || "gemini";
      const slot = args.accountSlot ?? 0;
      const limit = Math.min(50, Math.max(1, Math.round(Number(args.limit) || 5)));
      const res = await fetchBEILibraryAssets(target, slot, Math.max(limit, 10));
      if (!res.success) {
        return { content: [{ type: "text", text: `Failed to fetch library assets: ${res.message}` }], isError: true };
      }
      let assets = res.assets || [];
      if (args.searchQuery) {
        const q = String(args.searchQuery).toLowerCase();
        assets = assets.filter((a) => (a.alt || "").toLowerCase().includes(q) || (a.src || "").toLowerCase().includes(q));
      }
      assets = assets.slice(0, limit);
      if (assets.length === 0) {
        return { content: [{ type: "text", text: `No matching image assets found in Google Gemini Library (Slot ${slot}${args.searchQuery ? `, query: "${args.searchQuery}"` : ""}).` }] };
      }
      let downloadSection = "";
      if (args.downloadLatest && assets.length > 0) {
        const topAsset = assets[0];
        const topUrl = topAsset.highResUrl || topAsset.src;
        const saved = await saveLibraryAssetToFile(topUrl, "library_export");
        if (saved) {
          const formattedPath = saved.filePath.replace(/\\/g, "/");
          const fileName = path2.basename(saved.filePath);
          downloadSection = `DOWNLOADED TO DISK:
- Local file: ${saved.filePath} (${saved.sizeMB})
- Markdown link: [${fileName}](file:///${formattedPath})

`;
        }
      }
      let text = `Found ${assets.length} assets in Google Gemini Library (Slot ${slot}):

${downloadSection}`;
      assets.forEach((a, idx) => {
        text += `${idx + 1}. High-Res URL: ${a.highResUrl || a.src}
   Alt: ${a.alt || "Generated image"}

`;
      });
      return { content: [{ type: "text", text }] };
    } else if (name === "mythic_bei_generate") {
      if (typeof args.prompt !== "string" || !args.prompt.trim()) throw new Error("'prompt' is required.");
      assertReferencesPresent(args);
      const { prompt, wantTransparent, genMode } = buildGenerationPrompt(args);
      return withWarnings(await runBEIGeneration(args, prompt, wantTransparent, genMode), argWarnings);
    } else if (name === "mythic_smart_generate") {
      if (typeof args.prompt !== "string" || !args.prompt.trim()) throw new Error("'prompt' is required.");
      const engineChoice = args.engine || "auto";
      const { prompt, wantTransparent, genMode } = buildGenerationPrompt(args);
      validateAspectRatio(args.aspectRatio);
      if (engineChoice === "prompt-only") {
        return { content: [{ type: "text", text: formatPreparedImagePrompt(prompt, validateAspectRatio(args.aspectRatio)) }] };
      }
      assertReferencesPresent(args);
      const hasRefs = Array.isArray(args.images) && args.images.length > 0;
      if (engineChoice === "gemini-api" && hasRefs) {
        throw new Error("engine 'gemini-api' cannot send reference images, so they would be dropped. Nothing was sent. Use engine 'bei' or 'auto' with a Gemini tab open.");
      }
      if (engineChoice === "bei") {
        return withWarnings(await runBEIGeneration(args, prompt, wantTransparent, genMode), argWarnings);
      }
      if (engineChoice === "gemini-api") {
        return { content: [{ type: "text", text: await executeImageGeneration(prompt, validateAspectRatio(args.aspectRatio), "mythic_smart", args.geminiApiKey) }] };
      }
      const status = await checkMythicStatus();
      if (status.beiConnected && status.tabs.some((t) => t.target === "gemini" || t.target === "chatgpt")) {
        return withWarnings(await runBEIGeneration(args, prompt, wantTransparent, genMode), argWarnings);
      }
      if (hasRefs) {
        throw new Error("No BEI browser session is connected, and the API route cannot send reference images. Nothing was sent. Run mythic_status / mythic_launch_server and open a Gemini tab, then call again.");
      }
      if (args.geminiApiKey || status.hasGeminiApiKey) {
        return { content: [{ type: "text", text: await executeImageGeneration(prompt, validateAspectRatio(args.aspectRatio), "mythic_smart", args.geminiApiKey) }] };
      }
      return {
        content: [{
          type: "text",
          text: `CANNOT GENERATE: NO ENGINE READY

Status summary:
${status.summary}

Options to proceed:
1. Zero-Key BEI Route: Run 'mythic_launch_server', then open Chrome and log in at gemini.google.com.
2. Gemini API Route: Provide 'geminiApiKey' or set GEMINI_API_KEY in .env.local.
3. Prompt-only: Pass engine: 'prompt-only' to view the assembled prompt.`
        }],
        isError: true
      };
    } else if (name === "mythic_get_settings") {
      const settings = await getMythicSettings();
      if (!settings.success) {
        return { content: [{ type: "text", text: `Could not read MythicFrame settings: ${settings.error}
Is the server running? Try mythic_status or mythic_launch_server.` }], isError: true };
      }
      let text = `MYTHICFRAME ACTIVE SETTINGS (v${MCP_VERSION})

`;
      text += `\u2022 Bridge Status: ${settings.connected ? "CONNECTED" : "DISCONNECTED"} (Port ${settings.bridgePort})
`;
      text += `\u2022 Studio Web UI: http://localhost:${settings.webPort}
`;
      text += `\u2022 Extension Version: ${settings.extensionVersion ? `v${settings.extensionVersion}` : "not reported"}
`;
      text += `\u2022 Active Jobs Count: ${settings.activeJobsCount}

`;
      text += `Connected Accounts (${settings.accounts?.length || 0}):
`;
      (settings.accounts || []).forEach((acc) => {
        text += `  - Slot ${acc.slot}: ${acc.email} (${acc.tier || "tier unknown"})
`;
      });
      text += `
Connected Browser Tabs (${settings.tabs?.length || 0}):
`;
      (settings.tabs || []).forEach((tab) => {
        text += `  - [${tab.target}] Tab #${tab.tabId} (Slot ${tab.accountSlot ?? 0}) - ${tab.email || "pending"}
`;
      });
      return { content: [{ type: "text", text }] };
    } else if (name === "mythic_bei_editor_action") {
      try {
        const res = await executeBeiEditorAction({
          action: args.action,
          prompt: args.prompt || "",
          images: args.image ? [args.image] : [],
          coordinates: args.coordinates,
          maskStrokes: args.maskStrokes || [],
          hexColor: args.hexColor || "",
          target: "gemini",
          accountSlot: args.accountSlot ?? 0,
          timeoutSeconds: args.timeoutSeconds || 180
        });
        return {
          content: [{
            type: "text",
            text: `Gemini Editor Action (${args.action}) completed!
Saved File: ${res.filePath}
Job ID: ${res.jobId}
Elapsed: ${res.metadata?.elapsedMs ? Math.round(res.metadata.elapsedMs / 1e3) + "s" : "N/A"}`
          }]
        };
      } catch (err) {
        return {
          content: [{ type: "text", text: `Gemini Editor Action failed: ${err.message}` }],
          isError: true
        };
      }
    } else if (name === "mythic_bei_chat") {
      const prompt = args.prompt;
      const images = args.images || [];
      const target = args.target || "gemini";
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
          text: `BEI CHAT RESPONSE (Target: ${target}, Slot ${slot}):

${res.text}`
        }]
      };
    } else if (name === "mythic_extract_props") {
      const imagePath = args.image;
      if (!imagePath) {
        return {
          content: [{ type: "text", text: "Error: 'image' path or base64 data URI is required." }],
          isError: true
        };
      }
      const granularity = args.granularity || "standard";
      const mergeSymmetrical = args.mergeSymmetrical ?? true;
      const includeHeadBody = Boolean(args.includeHeadBody);
      const target = args.target || "gemini";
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
          text: `PROPS EXTRACTION COMPLETED VIA BEI (Mode: ${granularity}, Merge: ${mergeSymmetrical}):

${res.text}`
        }]
      };
    } else if (name === "mythic_list_art_styles") {
      let styles = [...ART_STYLES];
      const custom = readProjectFile(projectFilePath()).customStyles;
      if (Array.isArray(custom)) styles = [...styles, ...custom];
      if (args.category) {
        styles = styles.filter((s) => s.category?.toLowerCase() === String(args.category).toLowerCase());
      }
      if (args.query) {
        const q = String(args.query).toLowerCase().trim();
        styles = styles.filter(
          (s) => s.id.toLowerCase().includes(q) || s.name.toLowerCase().includes(q) || (s.description || "").toLowerCase().includes(q) || (s.promptSnippet || "").toLowerCase().includes(q) || (s.category || "").toLowerCase().includes(q)
        );
      }
      let output = `MYTHICFRAME ART STYLE LIBRARY (${styles.length} styles${args.query ? ` matching "${args.query}"` : ""}):

`;
      styles.forEach((s) => {
        output += `\u2022 ID: '${s.id}' - ${s.name} [${s.category || "General"}]
  Description: ${s.description || ""}
  Snippet: "${s.promptSnippet}"

`;
      });
      return { content: [{ type: "text", text: output }] };
    } else if (name === "mythic_apply_art_style") {
      const projectFile = projectFilePath();
      const projectData = readProjectFile(projectFile);
      const needle = String(args.styleId || "").toLowerCase().replace(/\s+(art\s+)?style$/, "").trim();
      const pool = [...Array.isArray(projectData.customStyles) ? projectData.customStyles : [], ...ART_STYLES];
      const targetStyle = pool.find((s) => s.id === args.styleId) || pool.find((s) => s.id.toLowerCase() === needle || s.name.toLowerCase() === needle) || pool.find((s) => s.id.toLowerCase().includes(needle) || s.name.toLowerCase().includes(needle));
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
      fs2.writeFileSync(projectFile, JSON.stringify(projectData, null, 2), "utf8");
      return {
        content: [{ type: "text", text: `Active art style set to '${styleName}' (ID: ${projectData.activeArtStyle.id}) in ${projectFile}.` }]
      };
    } else if (name === "mythic_create_art_style") {
      if (!args.id || !args.name || !args.promptSnippet) throw new Error("'id', 'name' and 'promptSnippet' are required.");
      const projectFile = projectFilePath();
      const projectData = readProjectFile(projectFile);
      if (!Array.isArray(projectData.customStyles)) projectData.customStyles = [];
      projectData.customStyles = projectData.customStyles.filter((s) => s.id !== args.id);
      projectData.customStyles.push({
        id: args.id,
        name: args.name,
        promptSnippet: args.promptSnippet,
        description: args.description || "",
        category: args.category || "Custom"
      });
      fs2.writeFileSync(projectFile, JSON.stringify(projectData, null, 2), "utf8");
      return {
        content: [{ type: "text", text: `Custom art style '${args.name}' (ID: ${args.id}) saved to ${projectFile}. Activate it with 'mythic_apply_art_style'.` }]
      };
    } else {
      throw new Error(`Unknown tool: ${request.params.name}`);
    }
  } catch (error) {
    return {
      content: [{ type: "text", text: `${request.params.name} failed: ${error.message}` }],
      isError: true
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
