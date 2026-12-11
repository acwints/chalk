import { createHash } from 'node:crypto'
import { HTTPException } from 'hono/http-exception'

export const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i
export const linkToken = /^[0-9a-f]{64}$/

export const error = (status, message) => new HTTPException(status, { message })
export const digest = token => createHash('sha256').update(token).digest()

export async function transaction(pool, work) {
  const db = await pool.connect()
  try {
    await db.query('BEGIN')
    const result = await work(db)
    await db.query('COMMIT')
    return result
  } catch (failure) {
    await db.query('ROLLBACK').catch(() => {})
    throw failure
  } finally {
    db.release()
  }
}
