import { createApp } from "vue";
import { createPinia } from "pinia";
import App from "./App.vue";
import "./style.css";
import "./appearance.css";

document.addEventListener("click", event => {
  if (event.target instanceof Element && event.target.closest("a")) event.preventDefault();
}, true);

createApp(App).use(createPinia()).mount("#app");
