import { RULE } from "./options.js";
import compressibleModel from "./rule.js";
import { VERSION } from "./version.js";

const plugin = {
  meta: { name: "slimmesh", version: VERSION },
  rules: { "compressible-model": compressibleModel },
};

plugin.configs = {
  recommended: {
    name: "slimmesh/recommended",
    plugins: { slimmesh: plugin },
    rules: { [RULE]: "warn" },
  },
};

export default plugin;
