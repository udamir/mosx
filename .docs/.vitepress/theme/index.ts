import type { Theme } from "vitepress"
import DefaultTheme from "vitepress/theme"
import { h } from "vue"

import StarButton from "./StarButton.vue"

export default {
  extends: DefaultTheme,
  Layout: () => h(DefaultTheme.Layout, null, { "nav-bar-content-after": () => h(StarButton) }),
} satisfies Theme
