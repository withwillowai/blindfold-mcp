# Changelog

This project follows [semantic versioning](https://semver.org). Until 1.0, minor versions can break things.

## 0.1.0

First release.

- `execute` and `inspect`: queries over your MCP tools whose results the agent doesn't see
- Mistakes in a query are explained before anything runs, with a suggestion for a misspelled name
- Connections by web address, command or JSON, with OAuth, API keys and a switch for each tool
- Results in the browser, and in clients that support MCP Apps
- Agents connect over stdio, or over HTTP with a key or OAuth
- Docker image and Docker Compose file
