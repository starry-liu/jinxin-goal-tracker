import { createApp } from './app.js'
const { app } = await createApp({ live: true })
for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => void app.close())
await app.listen({ host: '0.0.0.0', port: 8080 })
