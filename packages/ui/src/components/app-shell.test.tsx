import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { AppShell } from "./app-shell.tsx";
import { Page, PageHeader, PageSection } from "./page.tsx";

const Icon = () => null;

describe("AppShell", () => {
  // A second <main> (shadcn's SidebarInset ships one) breaks screen-reader landmark navigation.
  it("has exactly one main landmark around a page", () => {
    const html = renderToStaticMarkup(
      <AppShell
        brand="School"
        nav={[{ label: "Main", items: [{ label: "Home", href: "/", icon: Icon, isActive: true }] }]}
        header="Home"
        footer="Footer"
      >
        <Page>
          <PageHeader title="Home" />
          <PageSection title="Today">Content</PageSection>
        </Page>
      </AppShell>,
    );
    const mains = html.match(/<main[\s>]|role="main"/g) ?? [];
    expect(mains).toHaveLength(1);
  });
});
