// @ts-check
import starlight from "@astrojs/starlight";
import { defineConfig } from "astro/config";

// The help site (#29). Pages are plain Markdown in src/content/docs; the app's
// Help panel reads the same files. English is the root locale, Arabic is right to left.
export default defineConfig({
  integrations: [
    starlight({
      title: "school-os help",
      defaultLocale: "root",
      locales: {
        root: { label: "English", lang: "en" },
        ar: { label: "العربية", dir: "rtl" },
      },
      sidebar: [
        {
          label: "Start here",
          translations: { ar: "ابدأ هنا" },
          items: ["getting-started"],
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
            "export-rosters",
            "projects",
            "staff-permissions",
            "webhooks",
            "read-feedback",
          ],
        },
      ],
    }),
  ],
});
