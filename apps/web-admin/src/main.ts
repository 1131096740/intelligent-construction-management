import { createApp } from "vue";
import { createStoreRegistry } from "./stores/reactive-store";
import "tdesign-vue-next/es/style/index.css";
import "./app/fonts.css";
import "./app/design-tokens.css";
import "./app/responsive-layout.css";
import "./app/business-layout.css";
import "./app/approval-detail-layout.css";
import "./styles/print.css";
import { installMobileViewport } from "./app/mobile-viewport";
import {
  globalErrorHandlerPlugin,
  installVitePreloadErrorHandler
} from "./app/chunk-reload-guard";
import { createUnhandledRejectionHandler } from "./app/unhandled-rejection";
import App from "./app/App.vue";
import { useAuthStore } from "./auth/auth.store";
import { router } from "./routes";

installVitePreloadErrorHandler();
window.addEventListener("unhandledrejection", createUnhandledRejectionHandler());

const app = createApp(App);
const storeRegistry = createStoreRegistry();

app.use(globalErrorHandlerPlugin);
app.use(storeRegistry);
useAuthStore().restore();

app.use(router).mount("#app");
installMobileViewport();
