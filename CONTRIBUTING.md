# Contributing

Thank you for helping. Bug reports, fixes and documentation are all welcome. For a larger change, open an issue first so we can agree on the direction.

## Setup

You need Node.js 22.18 or later, which runs TypeScript directly. (The published package also works on older 22 versions.)

```sh
git clone https://github.com/withwillowai/blindfold-mcp && cd blindfold-mcp
npm install
npm run dev      # restarts when you change a file; prints a link that signs you in
npm test         # Vitest; `npm run test:watch` repeats on each change
npm run check    # lint, types and tests
npm run build    # makes dist/, which is what npm publishes
```

To keep your own configuration out of the way, use another folder and port:

```sh
BLINDFOLD_HOME=/tmp/blindfold PORT=4400 npm run dev
```

To try your copy in an agent, use `node /path/to/blindfold-mcp/src/cli.ts stdio` as the command.

You need the build only to try the published form. Because Node.js removes the types without compiling, write imports with their `.ts` extension, and leave out enums and parameter properties. `npm run typecheck` tells you.

[How it works](docs/how-it-works.md) explains which file does what.

## Rules for a change

1. **Nothing new may reach the agent by accident.** Every answer to an agent goes through `src/core/contract.ts`. If your change adds something the agent can see, say so in the pull request, explain what it reveals, and add a test that fails without the protection.
2. **Never log data.** Error messages from tools can quote it. Show them to the user as a result.
3. **Test behavior.** Tests start a real Blindfold with real MCP clients. `tests/helpers.ts` makes that short.
4. **Keep it small.** A new dependency or setting needs a good reason.
5. **Describe every new environment variable** in `.env.example` and the README.

`npm run format` fixes the style.

## Releasing (maintainers)

1. Update `CHANGELOG.md` and run `npm version <patch|minor|major>`.
2. Push the commit and the tag. The release workflow publishes to npm and to the GitHub container registry.

By contributing, you agree that your work is under the [MIT license](LICENSE), and to follow the [code of conduct](CODE_OF_CONDUCT.md).
