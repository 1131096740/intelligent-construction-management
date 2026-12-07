import { createApp, type App as VueApp, type Plugin } from "vue";
import { createPinia } from "pinia";
import {
  Alert,
  Aside,
  Badge,
  Button,
  Card,
  Checkbox,
  CheckboxGroup,
  Collapse,
  CollapsePanel,
  Content,
  DatePicker,
  Descriptions,
  DescriptionsItem,
  Dialog,
  DialogPlugin,
  Drawer,
  Dropdown,
  DropdownItem,
  DropdownMenu,
  Empty,
  Form,
  FormItem,
  Header,
  Input,
  InputNumber,
  Layout,
  Link,
  Loading,
  MessagePlugin,
  Option,
  Pagination,
  Popconfirm,
  Popup,
  Radio,
  RadioButton,
  RadioGroup,
  Select,
  Space,
  StepItem,
  Steps,
  Switch,
  TabPanel,
  Table,
  Tabs,
  Tag,
  Textarea,
  Timeline,
  TimelineItem,
  Tooltip,
  Upload
} from "tdesign-vue-next";
import "tdesign-vue-next/es/style/index.css";
import "./app/design-tokens.css";
import "./app/responsive-layout.css";
import "./app/business-layout.css";
import { installMobileViewport } from "./app/mobile-viewport";
import App from "./app/App.vue";
import { useAuthStore } from "./auth/auth.store";
import { router } from "./routes";

function installTDesign(app: VueApp) {
  // Register the controls used by templates so Rollup can drop the rest.
  const plugins: Plugin[] = [
    Alert,
    Aside,
    Badge,
    Button,
    Card,
    Checkbox,
    CheckboxGroup,
    Collapse,
    CollapsePanel,
    Content,
    DatePicker,
    Descriptions,
    DescriptionsItem,
    Dialog,
    DialogPlugin,
    Drawer,
    Dropdown,
    DropdownItem,
    DropdownMenu,
    Empty,
    Form,
    FormItem,
    Header,
    Input,
    InputNumber,
    Layout,
    Link,
    Loading,
    MessagePlugin,
    Option,
    Pagination,
    Popconfirm,
    Popup,
    Radio,
    RadioButton,
    RadioGroup,
    Select,
    Space,
    StepItem,
    Steps,
    Switch,
    TabPanel,
    Table,
    Tabs,
    Tag,
    Textarea,
    Timeline,
    TimelineItem,
    Tooltip,
    Upload
  ];
  for (const plugin of plugins) app.use(plugin);
}

const app = createApp(App);
const pinia = createPinia();

app.use(pinia);
useAuthStore().restore();

app.use(router).use(installTDesign).mount("#app");
installMobileViewport();
