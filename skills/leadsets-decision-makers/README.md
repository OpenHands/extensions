# Leadsets: find decision-makers at a company

Turns one company domain into a ranked list of the people most likely to buy what you sell, using the hosted Leadsets MCP server (`https://mcp.leadsets.ai`).

Source: [leadsets/leadsets-skills](https://github.com/leadsets/leadsets-skills/tree/main/skills/decision-makers-at-company) (MIT).

## Requirements

- The Leadsets MCP server connected to your agent at `https://mcp.leadsets.ai` ([setup](https://www.leadsets.ai/docs/mcp)).
- A Leadsets account. Sign up free at https://www.leadsets.ai/signup: 1,000 free enrichments plus 100 free search records, no card.

## Example

> Who are the decision-makers at northwind.co for our revenue forecasting tool? Give me the top 10 and drop them in a CSV.

The skill profiles the company, probes the filters with a one-record search, pulls the buying group, ranks each person as economic buyer, champion or influencer, and returns a table or CSV with email status shown exactly as returned.
