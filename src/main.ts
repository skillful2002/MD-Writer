import { createApp } from "vue";
import { createPinia } from "pinia";
import App from "./App.vue";
import "./assets/styles/main.css";
import "./assets/styles/settings.css";

const app = createApp(App);
const pinia = createPinia();

app.use(pinia);
app.mount("#app");
