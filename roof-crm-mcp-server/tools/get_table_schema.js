import { query } from "../db.js"

export async function getTableSchema(input) {
    const tableName = input?.table_name || "roof_damage_crm_demo"

    console.error("Fetching schema for table:", tableName)

    const sql = `
        SELECT column_name, data_type, is_nullable
        FROM information_schema.columns
        WHERE table_name = $1
        ORDER BY ordinal_position
    `

    const rows = await query(sql, [tableName])

    if (rows.length === 0) {
        throw new Error(`Table "${tableName}" not found or has no columns.`)
    }

    return {
        table: tableName,
        columns: rows.map(r => ({
            name: r.column_name,
            type: r.data_type,
            nullable: r.is_nullable === "YES"
        })),
        column_names: rows.map(r => r.column_name)
    }
}
