/** Data credits and the fan-project notice, shown at the bottom of each page. */
export function SiteFooter() {
  const link = "underline underline-offset-2 hover:text-foreground";
  return (
    <footer className="mt-10 border-t border-border/40 pt-4 text-center text-[11px] leading-relaxed text-muted-foreground">
      <p>
        Game data from{" "}
        <a className={link} href="https://www.npmjs.com/package/genshin-db" target="_blank" rel="noreferrer">
          genshin-db
        </a>
        , buff data from{" "}
        <a className={link} href="https://github.com/frzyc/genshin-optimizer" target="_blank" rel="noreferrer">
          Genshin Optimizer
        </a>{" "}
        (MIT), Manekin data from{" "}
        <a className={link} href="https://gi.yatta.moe/" target="_blank" rel="noreferrer">
          Project Amber
        </a>
        , icons from{" "}
        <a className={link} href="https://enka.network/" target="_blank" rel="noreferrer">
          Enka.Network
        </a>
        , guides by{" "}
        <a className={link} href="https://keqingmains.com/" target="_blank" rel="noreferrer">
          KeqingMains
        </a>
        .
      </p>
      <p>
        Genshin Impact and all related assets are © COGNOSPHERE PTE. LTD. / HoYoverse. A fan-made project with no
        official affiliation.
      </p>
    </footer>
  );
}
