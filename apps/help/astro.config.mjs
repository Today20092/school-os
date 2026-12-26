// @ts-check
import starlight from "@astrojs/starlight";
import { defineConfig } from "astro/config";

// The public website, linked from the sidebar. Change this one line when the site moves to its own domain.
const siteUrl = "https://school-os-site.ayoub-abedrabbo.workers.dev/";

// Starlight sets data-theme; the app's tokens switch on the "dark" class, so keep the two in step.
const syncDarkClass = `(() => {
  const root = document.documentElement;
  const sync = () => root.classList.toggle("dark", root.dataset.theme === "dark");
  new MutationObserver(sync).observe(root, { attributes: true, attributeFilter: ["data-theme"] });
  sync();
})();`;

// The help site (#29). Pages are plain Markdown in src/content/docs; the app's
// Help panel reads the same files. English is the root locale, Arabic is right to left.
export default defineConfig({
  site: "https://school-os-help.ayoub-abedrabbo.workers.dev",
  integrations: [
    starlight({
      title: "school-os help",
      // The logo keeps its own colours: sunlit on light, reverse on dark (brand/README.md).
      logo: {
        light: "../../brand/svg/horizontal-sunlit.svg",
        dark: "../../brand/svg/horizontal-reverse.svg",
        alt: "school-os help",
        replacesTitle: true,
      },
      favicon: "/icon.svg",
      head: [
        { tag: "script", content: syncDarkClass },
        { tag: "link", attrs: { rel: "icon", href: "/favicon.ico", sizes: "32x32" } },
        { tag: "link", attrs: { rel: "apple-touch-icon", href: "/apple-touch-icon.png" } },
      ],
      customCss: ["@school-os/ui/fonts.css", "@school-os/ui/tokens.css", "./src/styles/brand.css"],
      defaultLocale: "root",
      locales: {
        root: { label: "English", lang: "en" },
        ar: { label: "العربية", dir: "rtl" },
      },
      sidebar: [
        {
          label: "school-os home",
          translations: { ar: "الصفحة الرئيسية لـ school-os" },
          link: siteUrl,
        },
        {
          label: "Start here",
          translations: { ar: "ابدأ هنا" },
          items: ["getting-started", "quiet-hours", "keyboard-shortcuts"],
        },
        {
          label: "Parents and students",
          translations: { ar: "أولياء الأمور والطلاب" },
          items: [
            "see-grades",
            "explain-absence",
            "messages",
            "add-to-your-calendar",
            "book-a-conference",
            "surveys",
            "order-lunch",
          ],
        },
        {
          label: "Teachers",
          translations: { ar: "المعلمون" },
          items: ["take-attendance", "enter-grades"],
        },
        {
          label: "Office and principal",
          translations: { ar: "الإدارة والمدير" },
          items: [
            "import-students",
            "send-emergency-alert",
            "weekly-memo",
            "export-rosters",
            "projects",
            "staff-permissions",
            "webhooks",
            "read-feedback",
            "record-drills",
            "curriculum-standards",
            "school-settings",
          ],
        },
      ],
    }),
  ],
});
