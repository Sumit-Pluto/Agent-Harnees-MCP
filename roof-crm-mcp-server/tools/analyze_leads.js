import { query } from "../db.js"
import { z } from "zod"

export const analyzeLeadsSchema = z.object({
    sql_query: z.string().describe("A SQL SELECT query to extract analytics or search for specific data from the roof_damage_crm_demo table.")
})

export async function analyzeLeads(input) {
    const parsed = analyzeLeadsSchema.parse(input)

    // Safety check: ensure it's a SELECT query
    if (!parsed.sql_query.trim().toUpperCase().startsWith("SELECT")) {
        throw new Error("Safety Error: Only SELECT queries are allowed.")
    }

    console.error("Executing Analytics SQL:", parsed.sql_query)

    try {
        const rows = await query(parsed.sql_query)

        return {
            results: rows,
            count: rows.length
        }
    } catch (error) {
        console.error("SQL Execution Error:", error)
        throw new Error(`Database error: ${error.message}`)
    }
}
