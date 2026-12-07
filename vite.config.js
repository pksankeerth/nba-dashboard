import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import gamesHandler from './api/games.js'

function localApiPlugin() {
  const attach = (middlewares) => {
    middlewares.use('/api/games', async (req, res, next) => {
      if (req.url && req.url !== '/' && !req.url.startsWith('/?')) return next()
      const url = new URL(req.url || '/', 'http://localhost')
      req.query = Object.fromEntries(url.searchParams.entries())
      const wrappedRes = {
        statusCode: 200,
        setHeader: (k, v) => res.setHeader(k, v),
        status(code) {
          this.statusCode = code
          return this
        },
        json(payload) {
          res.statusCode = this.statusCode
          res.setHeader('Content-Type', 'application/json')
          res.end(JSON.stringify(payload))
        },
        end(body) {
          res.statusCode = this.statusCode
          res.end(body)
        },
      }
      try {
        await gamesHandler(req, wrappedRes)
      } catch (err) {
        next(err)
      }
    })
  }
  return {
    name: 'local-api-games',
    configureServer(server) {
      attach(server.middlewares)
    },
    configurePreviewServer(server) {
      attach(server.middlewares)
    },
  }
}

export default defineConfig({
  plugins: [react(), localApiPlugin()],
})
