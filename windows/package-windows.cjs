const { join, resolve } = require('node:path');

async function main() {
  const version = process.argv[2] ?? require('./package.json').version;
  if (!/^\d+\.\d+\.\d+(?:-[\w.-]+)?$/.test(version)) {
    throw new Error('Expected a version such as 0.2.0.');
  }
  const root = resolve(__dirname, '..');
  const { packager } = await import('@electron/packager');
  await packager({
    dir: __dirname,
    out: join(root, 'dist'),
    name: 'Chalk',
    platform: 'win32',
    arch: 'x64',
    appVersion: version,
    asar: true,
    overwrite: true,
    extraResource: [join(root, 'design', 'chalk-icon.png'), join(root, 'LICENSE')],
    ignore: [/\.test\.cjs$/, /\/smoke\.cjs$/, /\/package-windows\.cjs$/, /\/package-lock\.json$/],
  });
}

main().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
