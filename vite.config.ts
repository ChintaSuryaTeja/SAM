import react from '@vitejs/plugin-react';
import { defineConfig, type Plugin } from 'vite';

const api = 'http://127.0.0.1:8000';
const proxy = { '/api': { target: api, ws: true } };

function protectDevPages(): Plugin {
  return {
    name: 'sam-dev-page-guard',
    configureServer(server) {
      server.middlewares.use(async (request, response, next) => {
        const path = new URL(request.url ?? '/', 'http://127.0.0.1').pathname.replace(/\/+$/, '') || '/';
        if (!['/', '/sign-in', '/index.html', '/prototype', '/projects'].includes(path) && !path.startsWith('/projects/')) {
          return next();
        }
        try {
          const check = await fetch(`${api}/api/auth/session`, {
            headers: { Cookie: request.headers.cookie ?? '' },
          });
          const destination = path === '/sign-in' && check.ok ? '/'
            : path !== '/sign-in' && check.status === 401 ? '/sign-in' : null;
          response.setHeader('Cache-Control', 'no-store');
          if (destination) {
            response.writeHead(303, { Location: destination }).end();
          } else if (check.ok || path === '/sign-in') next();
          else response.writeHead(503).end('SAM API unavailable');
        } catch {
          response.writeHead(503).end('SAM API unavailable');
        }
      });
    },
  };
}

export default defineConfig({
  plugins: [react(), protectDevPages()],
  publicDir: false,
  server: {
    host: '127.0.0.1', proxy,
    fs: { allow: ['src', 'node_modules', 'index.html'] },
  },
  preview: { host: '127.0.0.1', proxy },
});
