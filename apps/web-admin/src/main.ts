import { createApp } from "vue";
import { createPinia } from "pinia";
import "tdesign-vue-next/es/style/index.css";
import "./app/design-tokens.css";
import "./app/responsive-layout.css";
import "./app/business-layout.css";
import "./app/approval-detail-layout.css";
import { installMobileViewport } from "./app/mobile-viewport";
import App from "./app/App.vue";
import { useAuthStore } from "./auth/auth.store";
import { router } from "./routes";

const app = createApp(App);
const pinia = createPinia();

app.use(pinia);
useAuthStore().restore();

app.use(router).mount("#app");
installMobileViewport();
