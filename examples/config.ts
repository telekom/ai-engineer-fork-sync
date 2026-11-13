import { definePatch, type ForkSyncConfigInput } from "../src/config"

export const config: ForkSyncConfigInput = {
  packageName: "@aie/example",
  npmScope: "@aie",
  defaultAieRef: "v1.0.0-aie",
  packageDir: "packages/example",
  patches: [
    definePatch({
      id: "publish-github",
      title: "@aie GitHub Packages publishing",
      strategy: "add",
      intent: "Publishing targets GitHub Packages under the @aie npm scope.",
      targets: ["packages/example/script/publish-github.ts"],
      verify: [
        { pattern: 'const scope = "@aie"', path: "packages/example/script/publish-github.ts" },
      ],
    }),
  ],
}
