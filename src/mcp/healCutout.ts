import fs from "fs";
import path from "path";
import { execFile } from "child_process";

export const HEAL_KEYS = ['auto', 'green', 'blue', 'magenta', 'none'];
const INSTALL_HINT = 'python -m pip install numpy scipy opencv-python';

interface RunResult { code: number | string; out: string; err: string }

const run = (cmd: string, args: string[], timeout: number): Promise<RunResult> => new Promise((resolve) => {
  execFile(cmd, args, {
    timeout, windowsHide: true, maxBuffer: 4 * 1024 * 1024,
    env: { ...process.env, PYTHONDONTWRITEBYTECODE: '1', PYTHONIOENCODING: 'utf-8' }
  }, (error: any, stdout, stderr) => resolve({
    code: error ? (error.killed ? 'timeout' : error.code ?? 'failed') : 0, out: String(stdout), err: String(stderr)
  }));
});

let python: string[] | null = null;

/** First Python that has the packages the scripts need. MYTHICFRAME_PYTHON overrides the search. */
async function findPython(): Promise<string[]> {
  if (python) return python;
  const asked = process.env.MYTHICFRAME_PYTHON;
  const candidates = asked ? [[asked]] : [['python'], ['py', '-3'], ['python3']];
  for (const [cmd, ...pre] of candidates) {
    if ((await run(cmd, [...pre, '-c', 'import numpy, scipy, cv2'], 60000)).code === 0) return (python = [cmd, ...pre]);
  }
  throw new Error(`Python 3 with numpy, scipy and opencv-python was not found (tried: ${candidates.map((c) => c.join(' ')).join(', ')}). Ask the user to run: ${INSTALL_HINT}. A specific Python can be set in MYTHICFRAME_PYTHON. Nothing was changed.`);
}

const lastLine = (r: RunResult) => (r.err.trim() || r.out.trim() || `exit ${r.code}`).split('\n').pop();

/** `<base><suffix>.png`, numbered when a cutout or its proof sheet with that name already exists. */
function freeName(base: string): { output: string; proof: string } {
  for (let i = 1; ; i++) {
    const stem = `${base}_cutout${i > 1 ? `_v${i}` : ''}`;
    const names = { output: `${stem}.png`, proof: `${stem}_proof.png` };
    if (!fs.existsSync(names.output) && !fs.existsSync(names.proof)) return names;
  }
}

/** Raw key-color picture (or a damaged cutout) -> transparent PNG, edge scores and a proof sheet. Never overwrites a file. */
export async function healCutout(root: string, args: any): Promise<string> {
  const image = path.resolve(String(args.image).trim().replace(/^file:\/\/\/?(?=[A-Za-z]:|\/)/i, ''));
  if (!fs.existsSync(image) || !fs.statSync(image).isFile()) throw new Error(`Image file not found: ${image}`);
  if (!fs.statSync(image).size) throw new Error(`Image file is empty: ${image}`);
  for (const [opt, min, max] of [['height', 16, 8192], ['line', 0, 1], ['band', 1, 8], ['islands', 0, 1e6]] as [string, number, number][]) {
    if (args[opt] !== undefined && !(args[opt] >= min && args[opt] <= max)) throw new Error(`'${opt}' must be between ${min} and ${max}.`);
  }
  let { output, proof } = freeName(image.replace(/\.[^.\\/]+$/, ''));
  if (args.output) {
    output = path.resolve(String(args.output).trim());
    if (!/\.png$/i.test(output)) throw new Error('output must end in .png (JPEG has no transparency).');
    proof = output.replace(/\.png$/i, '_proof.png');
    for (const f of [output, proof]) if (fs.existsSync(f)) throw new Error(`File already exists, choose another output name: ${f}`);
  }

  const scripts = path.join(root, '.gemini', 'skills', 'cutout-edge-healing', 'scripts');
  if (!fs.existsSync(path.join(scripts, 'heal_edges.py'))) throw new Error(`Healing scripts not found in ${scripts}.`);
  const [cmd, ...pre] = await findPython();
  const key: string = args.key || 'auto';
  const healArgs = [path.join(scripts, 'heal_edges.py'), image, output, ...(key === 'none' ? [] : ['--key', key])];
  if (args.height !== undefined) healArgs.push('--height', String(Math.round(args.height)));
  if (args.trim) healArgs.push('--trim');
  for (const opt of ['line', 'band']) if (args[opt] !== undefined) healArgs.push(`--${opt}`, String(args[opt]));
  if (args.islands !== undefined) healArgs.push('--islands', String(Math.round(args.islands)));

  const healed = await run(cmd, [...pre, ...healArgs], 300000);
  if (healed.code !== 0 || !fs.existsSync(output)) {
    throw new Error(`Cutout failed: ${lastLine(healed)}. The original is unchanged. Only flat green, blue or magenta backgrounds can be removed; an image that is already transparent needs key 'green', 'blue', 'magenta' (the color that was removed) or 'none'.`);
  }
  const used = healed.out.match(/key=(green|blue|magenta)/)?.[1];
  const checked = await run(cmd, [...pre, path.join(scripts, 'check_edges.py'), output, '--sheet', proof, ...(used ? ['--key', used] : [])], 300000);
  // Exit code 1 only means that a limit is broken; without a score table the check itself crashed.
  const scored = /\blimit\b/.test(checked.out);
  const failed = [...checked.out.matchAll(/^(\w+).*FAIL\s*$/gm)].map((m) => m[1]);
  const touches = checked.out.match(/^touches.*\[(.+)\]/m)?.[1];
  const link = (f: string) => `[${path.basename(f)}](file:///${encodeURI(f.replace(/\\/g, '/'))})`;
  return [
    failed.length ? `WARNING: edge check over the limit for: ${failed.join(', ')}. Look at the proof sheet before using this file.` : '',
    touches ? `WARNING: the figure runs into the edge of the picture (${touches}); it may be cut off.` : '',
    `TRANSPARENT CUTOUT SAVED: ${output}`,
    `Size: ${healed.out.match(/-> (\d+x\d+)/)?.[1] || 'unknown'}`,
    used ? `Background removed: ${used}` : '',
    fs.existsSync(proof) ? `Proof sheet (worst spots, enlarged): ${proof}` : '',
    `Original kept: ${image}`,
    scored ? `Edge scores (lower is better):\n${checked.out.replace(/^sheet .*$/m, '').trimEnd()}` : `WARNING: the edge check did not run: ${lastLine(checked)}`,
    `Now look at the cutout and the proof sheet. Very thin lines (bowstrings, single hairs, chains) can disappear: compare with the original, and if one is missing tell the user and offer to generate a larger picture.`,
    `Show the user the cutout and the link ${link(output)}.`
  ].filter(Boolean).join('\n');
}
