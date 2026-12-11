const api = process.env.CHALK_API_ORIGIN ? new URL(process.env.CHALK_API_ORIGIN) : null
const workspaceHeaders = [
  { key: 'X-Robots-Tag', value: 'noindex, nofollow' },
  { key: 'Referrer-Policy', value: 'no-referrer' },
]

if (api && api.protocol !== 'https:') {
  throw new Error('CHALK_API_ORIGIN must be an HTTPS origin.')
}

export const config = {
  framework: 'vite',
  installCommand: 'npm ci',
  buildCommand: 'npm run build',
  outputDirectory: 'dist',
  redirects: [
    {
      source: '/:path*',
      has: [{ type: 'host', value: 'chalk-rose.vercel.app' }],
      destination: 'https://arrowclip.com/:path*',
      permanent: true,
    },
  ],
  rewrites: [
    { source: '/app', destination: '/app/index.html' },
    { source: '/app/', destination: '/app/index.html' },
    { source: '/privacy', destination: '/privacy/index.html' },
    { source: '/privacy/', destination: '/privacy/index.html' },
    ...(api ? [{ source: '/api/:path*', destination: `${api.origin}/api/:path*` }] : []),
  ],
  headers: [
    ...['/app', '/app/', '/app/:path*'].map(source => ({ source, headers: workspaceHeaders })),
    { source: '/api/:path*', headers: [{ key: 'Cache-Control', value: 'no-store' }] },
  ],
}
