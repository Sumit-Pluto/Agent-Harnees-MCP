import { query } from "../db.js"
import { z } from "zod"

export const searchLeadsSchema = z.object({
    city: z.string().optional(),
    state: z.string().optional(),
    damage_type: z.string().optional()
})

export async function searchLeads(input) {
    const parsed = searchLeadsSchema.parse(input)

    let sql = "SELECT * FROM roof_damage_crm_demo WHERE 1=1"
    const params = []

    if (parsed.state) {
        params.push(parsed.state.toUpperCase())
        sql += ` AND state=$${params.length}`
    }

    if (parsed.city) {
        params.push(parsed.city)
        sql += ` AND city=$${params.length}`
    }

    if (parsed.damage_type) {
        params.push(parsed.damage_type)
        sql += ` AND damage_type=$${params.length}`
    }

    console.error("Tool called with:", input)
    console.error("SQL:", sql)
    console.error("Params:", params)

    const rows = await query(sql, params)

    return {
        leads: rows,
        count: rows.length
    }
}
