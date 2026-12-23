// Makes the copy of src/ that goes into the finished app: smaller, and without comments or readable names.
const fs = require('fs');
const path = require('path');
const { minify } = require('terser');

const from = path.join(__dirname, '../src');
const to = path.join(__dirname, '../pack/src');

(async () => {
  fs.rmSync(path.dirname(to), { recursive: true, force: true });
  for (const f of fs.readdirSync(from, { recursive: true })) {
    if (fs.statSync(path.join(from, f)).isDirectory()) continue;
    let text = fs.readFileSync(path.join(from, f), 'utf8');
    // Scripts of one page can use each other's names, so those at the top of a file stay as they are there.
    const module = !/^(ui|overlay)\//.test(f);
    if (f.endsWith('.js')) text = (await minify(text, { compress: { passes: 2 }, mangle: { toplevel: module }, format: { comments: false } })).code;
    else text = text.replace(f.endsWith('.css') ? /\/\*[^]*?\*\//g : /<!--[^]*?-->/g, '').replace(/^\s+/gm, '');
    fs.mkdirSync(path.dirname(path.join(to, f)), { recursive: true });
    fs.writeFileSync(path.join(to, f), text);
  }
})().catch((e) => { console.error(e); process.exit(1); });
