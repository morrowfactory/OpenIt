import { LanguageSwitcher } from "@/components/LanguageSwitcher";
import { useI18n } from "@/i18n";
import stories from "@/i18n/about.json";

export default function About() {
  const { t, language } = useI18n();
  const story = stories[language];
  const companyUrl = language === "zh"
    ? "https://www.coriton.cn/"
    : "https://www.coriton.com/";

  function richText(text: string) {
    return text.split(/(\{\w+\})/).map(part => {
      if (part === "{viewer}" || part === "{cargo}") {
        return <strong key={part}>{t(part === "{viewer}" ? "brand.name" : "home.cargoPlanner")}</strong>;
      }
      if (part === "{companyFull}" || part === "{company}") {
        const name = part === "{companyFull}" ? "康瑞通（CORITON）" : "康瑞通";
        return (
          <a key={part} href={companyUrl} target="_blank" rel="noopener noreferrer"
            className="text-[#1459c0] underline underline-offset-4">
            {language === "zh" ? name : "CORITON"}
          </a>
        );
      }
      return part;
    });
  }

  return (
    <div className="min-h-screen bg-[#f3f6fa] pb-16 text-[#132844] print:bg-white print:pb-0">
      <nav className="bg-[#081d36] text-white print:hidden">
        <div className="mx-auto flex w-[94%] max-w-[850px] flex-wrap items-center gap-3 py-3.5">
          <a href="/" className="font-bold hover:underline">{t("brand.name")}</a>
          <a href="/cargo/" className="text-sm text-blue-100 hover:underline">{t("home.cargoPlanner")}</a>
          <div className="ms-auto"><LanguageSwitcher /></div>
        </div>
      </nav>
      <main className="mx-auto mt-7 w-[94%] max-w-[850px] rounded-xl border border-[#d9e2f0] bg-white p-[clamp(20px,6vw,64px)] leading-[1.92] [overflow-wrap:anywhere] print:mt-0 print:w-full print:border-0 print:p-0
        [&_h2]:mt-9 [&_h2]:mb-3 [&_h2]:break-after-avoid [&_h2]:text-[clamp(19px,3vw,24px)] [&_h2]:leading-normal [&_h2]:font-bold [&_p]:my-3 [&_p]:break-inside-avoid">
        <header className="mb-6 border-b-2 border-[#195fdb] pb-5">
          <span className="font-semibold text-[#1256bd]">{t("about.link")}</span>
          <h1 className="mt-2 text-[clamp(25px,5vw,38px)] leading-[1.4] font-bold">{story.title}</h1>
        </header>
        <p>{richText(story.company)}</p>
        <p>{story.questions}</p>
        <p>{story.origin}</p>
        <h2>{story.viewerTitle}</h2>
        <p>{story.drawing}</p>
        <p>{story.problem}</p>
        <p>{richText(story.solution)}</p>
        <h2>{story.cargoTitle}</h2>
        <p>{story.request}</p>
        <p>{story.estimate}</p>
        <p>{richText(story.plan)}</p>
        <p>{story.caution}</p>
        <h2>{story.freeTitle}</h2>
        <p>{richText(story.ai)}</p>
        <p>{story.invitation}</p>
        <h2>{story.contributeTitle}</h2>
        <p>{story.contribute}</p>
        <ul className="space-y-3">
          {[
            { name: t("brand.name"), url: "https://github.com/morrowfactory/OpenIt" },
            { name: t("home.cargoPlanner"), url: "https://github.com/morrowfactory/open-cargo-planner" },
          ].map(({ name, url }) => (
            <li key={url}>
              <strong className="block">{name}</strong>
              <a href={url} dir="ltr" target="_blank" rel="noopener noreferrer"
                className="text-[#1459c0] underline underline-offset-4">
                {url}
              </a>
            </li>
          ))}
        </ul>
        <footer className="mt-7 text-end">{richText(story.signature)}</footer>
      </main>
    </div>
  );
}
