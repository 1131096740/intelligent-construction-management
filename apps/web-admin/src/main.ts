import { createApp } from "vue";
import { createPinia } from "pinia";
import "tdesign-vue-next/es/style/index.css";
import "./app/design-tokens.css";
import "./app/responsive-layout.css";
import "./app/business-layout.css";
import "./app/approval-detail-layout.css";
import { installMobileViewport } from "./app/mobile-viewport";
import {
  attemptStaleChunkReload,
  installVitePreloadErrorHandler,
  isStaleChunkError
} from "./app/chunk-reload-guard";
import App from "./app/App.vue";
import { useAuthStore } from "./auth/auth.store";
import { router } from "./routes";

const app = createApp(App);
const pinia = createPinia();

app.config.errorHandler = (error, _instance, info) => {
  if (isStaleChunkError(error) && attemptStaleChunkReload()) {
    return;
  }
  console.error("[web-admin] 未捕获界面异常", info, error);
};

installVitePreloadErrorHandler();

app.use(pinia);
const auth = useAuthStore();
auth.restore();
auth.installCrossTabSync(window, () => {
  const current = router.currentRoute.value;
  if (!current.meta.public) {
    void router.replace({ path: "/login", query: { redirect: current.fullPath } });
  }
});

app.use(router).mount("#app");
installMobileViewport();
