import { config } from './config.js'
import { buildApp } from './app.js'
import { createMemoryRepo } from './repo/memory.js'
import { createPostgresRepo } from './repo/postgres.js'
import { startSimulator } from './simulator.js'

const args = new Set(process.argv.slice(2))
const reset = args.has('--reset-db')

const repo = config.databaseUrl
  ? createPostgresRepo({ connectionString: config.databaseUrl })
  : createMemoryRepo()
await repo.init({ reset })

if (args.has('--exit')) {
  console.log(`[server] ${repo.kind} 仓库已${reset ? '重置并' : ''}初始化`)
  await repo.close()
  process.exit(0)
}

const app = await buildApp({ repo, config, logger: { level: config.logLevel } })

if (!config.ingestToken) app.log.warn('未设置 INGEST_TOKEN：写接口已关闭，只能读')
if (!config.databaseUrl) app.log.warn('未设置 DATABASE_URL：使用内存仓库，重启后数据会丢失')

let stopSim = null
if (config.simulate) {
  stopSim = startSimulator({ service: app.service, intervalMs: config.simulateMs, log: app.log })
  app.log.info(`模拟数据流已开启（${config.simulateMs}ms 一拍）`)
}

for (const sig of ['SIGINT', 'SIGTERM']) {
  process.on(sig, async () => {
    stopSim?.()
    await app.close()
    await repo.close()
    process.exit(0)
  })
}

await app.listen({ host: config.host, port: config.port })
