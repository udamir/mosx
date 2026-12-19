import { defineConfig } from "vitepress"

export default defineConfig({
  base: "/mosx/",
  outDir: "../docs",
  transformHtml: html => html.replace(/^[ \t]+$/gm, ""),
  title: "Mosx",
  description: "Observable state and multiview replication",
  themeConfig: {
    socialLinks: [{ icon: "github", link: "https://github.com/udamir/mosx" }],
    search: { provider: "local" },
    editLink: {
      pattern: "https://github.com/udamir/mosx/edit/master/.docs/:path",
    },
  },
  locales: {
    root: {
      label: "English",
      lang: "en",
      themeConfig: {
        nav: [{ text: "Guide", link: "/overview" }, { text: "API", link: "/mosx-api" }],
        sidebar: [
          { text: "Guide", items: [
            { text: "Overview", link: "/overview" },
            { text: "Examples", link: "/examples" },
            { text: "Migrate from Colyseus", link: "/migrate-from-colyseus" },
            { text: "Upgrade from 0.8", link: "/native-runtime" },
            { text: "Decorator and schema examples", link: "/state-definition-examples" },
          ] },
          { text: "Reference", items: [
            { text: "Mosx API", link: "/mosx-api" },
            { text: "Schema builder", link: "/schema-api" },
            { text: "Tracker API", link: "/tracker-api" },
            { text: "Serializers", link: "/serializer" },
            { text: "Ordered batches", link: "/batch-delivery" },
            { text: "Tick replication", link: "/production-tick" },
            { text: "Performance", link: "/performance" },
            { text: "Mosx and Colyseus Schema", link: "/mosx-vs-colyseus-schema" },
          ] },
        ],
      },
    },
    ru: {
      label: "Русский",
      lang: "ru",
      themeConfig: {
        nav: [{ text: "Руководство", link: "/ru/overview" }],
        sidebar: [
          { text: "Обзор", link: "/ru/overview" },
          { text: "Mosx API", link: "/ru/mosx-api" },
          { text: "API трекера", link: "/ru/tracker-api" },
          { text: "Примеры", link: "/ru/examples" },
        ],
      },
    },
  },
})
