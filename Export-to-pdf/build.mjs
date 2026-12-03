import * as esbuild from 'esbuild';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';

const watch = process.argv.includes('--watch');
mkdirSync('dist', { recursive: true });

const inlineUi = {
  name: 'inline-ui',
  setup(build) {
    build.onEnd((res) => {
      if (res.errors.length) return;
      const js = res.outputFiles[0].text.replace(/<\/script/gi, '<\\/script');
      const html = readFileSync('src/ui.html', 'utf8').replace('/*__SCRIPT__*/', () => js);
      writeFileSync('dist/ui.html', html);
      console.log('dist/ui.html');
    });
  },
};

const common = { bundle: true, logLevel: 'info', minify: !watch };
const code = await esbuild.context({ ...common, entryPoints: ['src/code.ts'], outfile: 'dist/code.js', target: 'es2017' });
const ui = await esbuild.context({ ...common, entryPoints: ['src/ui.ts'], write: false, outfile: 'ui.js', target: 'chrome100', plugins: [inlineUi] });

if (watch) {
  await code.watch();
  await ui.watch();
} else {
  await code.rebuild();
  await ui.rebuild();
  await code.dispose();
  await ui.dispose();
}
