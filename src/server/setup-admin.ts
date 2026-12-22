import { Store } from './db/connection.js'
import { migrate, issueAdmin } from './db/migrate.js'
const db = new Store()
try {
  migrate(db, Date.now())
  console.log('admin 一次性初始化凭据（15 分钟有效）', issueAdmin(db, Date.now()))
} finally {
  db.close()
}
