import { configDefaults, defineConfig } from 'vitest/config';

// Desktop integration fixtures create temporary Codex homes with their own bundled plugins.
export default defineConfig({
  test: { exclude: [...configDefaults.exclude, 'artifacts/**', 'src-tauri/target/**'] },
});
