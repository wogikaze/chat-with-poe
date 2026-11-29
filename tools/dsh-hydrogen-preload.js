import { registerHooks } from "node:module";

// The bundled pi-ai uses thinkingBudget for unknown model IDs. Hydrogen
// requires the discrete thinkingLevel field, like Argon and Carbon.
registerHooks({
    load(url, context, nextLoad) {
        const module = nextLoad(url, context);
        if (!url.endsWith("/@earendil-works/pi-ai/dist/api/google-shared.js")) return module;
        const source = module.source.toString();
        return {
            ...module,
            source: source.replace(
                "/gemini-4-(?:argon|carbon)/",
                "/gemini-4-(?:argon|carbon|hydrogen)/",
            ),
        };
    },
});
