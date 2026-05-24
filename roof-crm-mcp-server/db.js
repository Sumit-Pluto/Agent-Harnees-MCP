import pkg from "pg"
import dotenv from "dotenv"

dotenv.config({ quiet: true })

const { Pool } = pkg

const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: {
    rejectUnauthorized: false
  },
  max: 10
})

export async function query(sql, params = []) {
  try {
    const result = await pool.query(sql, params)
    return result.rows
  } catch (error) {
    console.error("Database error:", error)
    throw error
  }
}