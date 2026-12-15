import { defineConfig } from "vite"

export default defineConfig({
    // Relative asset URLs so the built app works from any static subpath.
    base: "./",
    resolve: {
        alias: {
            // Use the full build so the in-DOM template in index.html can be compiled at runtime.
            vue: "vue/dist/vue.esm-bundler.js"
        }
    },
    build: {
        outDir: "dist",
        emptyOutDir: true
    }
})
