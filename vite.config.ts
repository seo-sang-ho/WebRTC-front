import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

export default defineConfig({
  plugins: [react()],
  define: {
    global: "globalThis", // <-- Node global 객체를 브라우저 globalThis로 매핑
  },
});
