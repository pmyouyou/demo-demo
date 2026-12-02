import { defineConfig } from "vite";

// 三个页面：宠物浮窗（index.html）、指标卡片（metrics.html）、设置窗（settings.html）
export default defineConfig({
  build: {
    rollupOptions: {
      input: {
        main: "index.html",
        metrics: "metrics.html",
        settings: "settings.html",
      },
    },
  },
});
