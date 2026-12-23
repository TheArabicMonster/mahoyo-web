import { describe, it, expect } from "vitest";
import { lex } from "@/kag/lexer.js";
import { parse } from "@/kag/parser.js";
import { Runtime } from "@/kag/runtime.js";

/** Exécute tout le script (les attentes de transition sont franchies) et rend l'état final. */
function runAll(source: string) {
  const runtime = new Runtime(parse(lex(source)));
  runtime.onWarning = () => {};
  for (let i = 0; i < 50; i++) {
    const step = runtime.step();
    if (step.stop.kind === "end") break;
  }
  return runtime.getSaveData().state;
}

const ids = (layers: readonly { id: string }[]) => layers.map((l) => l.id).sort();

/**
 * Transitions implicites (#409) : règles de `tagex.tjs` (`dotrans`) et des plugins
 * (`fgplugin.tjs`, `partbgplugin.tjs`). Scénarios inventés.
 */
describe("Runtime — transitions implicites (règles TJS, #409)", () => {
  it("@clfg time= sans page : preback puis transition, le calque disparaît de l'écran (oracle PC, #442)", () => {
    const state = runAll(`
@bg storage=fonda time=100
@fg storage=perso center=300 vcenter=288 index=1000 time=100
@fg storage=autre center=700 vcenter=288 index=1100 time=100
@clfg storage=perso time=500
`);
    expect(ids(state.fore.layers)).toEqual(["autre"]);
    expect(ids(state.back.layers)).toEqual(["autre"]);
  });

  it("@clfg sans time : le calque n'est retiré que de back", () => {
    const state = runAll(`
@bg storage=fonda time=100
@fg storage=perso center=300 vcenter=288 index=1000 time=100
@clfg storage=perso
`);
    expect(ids(state.fore.layers)).toEqual(["perso"]);
    expect(ids(state.back.layers)).toEqual([]);
  });

  it("@bg time=0 sans page : transition instantanée, le fond est affiché", () => {
    const state = runAll(`
@bg storage=fonda time=0 rule=crossfade
`);
    expect(state.fore.background).toBe("fonda");
    expect(state.back.background).toBe("fonda");
  });

  it("@bg sans page ni time : reste sur back (pas de transition)", () => {
    const state = runAll(`
@bg storage=fonda time=100
@bg storage=fondb
`);
    expect(state.fore.background).toBe("fonda");
    expect(state.back.background).toBe("fondb");
  });

  it("noback=1 sur une commande : back garde l'ancien affichage (échange sans backlay)", () => {
    const state = runAll(`
@bg storage=fonda time=100
@bg storage=fondb time=100 noback=1
`);
    expect(state.fore.background).toBe("fondb");
    expect(state.back.background).toBe("fonda");
  });

  it("backlay préalable : après @trans noback=1, @fg time repart du plan visible", () => {
    const state = runAll(`
@bg storage=fonda time=100
@bg storage=fondb
@fg storage=perso1 center=300 vcenter=288 index=1000
@trans rule=crossfade time=100 noback=1
@fg storage=perso2 center=700 vcenter=288 index=2000 time=100
`);
    // Sans la copie fore→back, la transition repartait de back = fonda sans perso1.
    expect(state.fore.background).toBe("fondb");
    expect(ids(state.fore.layers)).toEqual(["perso1", "perso2"]);
  });

  it("preback=0 : pas de copie préalable, la page arrière est utilisée telle quelle", () => {
    const state = runAll(`
@bg storage=fonda time=100
@bg storage=fondb
@trans rule=crossfade time=100 noback=1
@chgfg storage=perso2 time=100 preback=0
`);
    expect(state.fore.background).toBe("fonda");
  });

  it("calque logé dans un partbg (partbgid=) : jamais de backlay préalable", () => {
    const state = runAll(`
@bg storage=fonda time=100
@partbg storage=panneau srcleft=0 srctop=0 width=400 height=300 center=300 vcenter=288 index=1000 noclear=1 id=pb1
@fg storage=perso center=100 vcenter=100 index=1100 partbgid=pb1 time=100
`);
    // Le partbg préparé sur back (sans transition) est conservé : le personnage s'y loge.
    expect(ids(state.fore.layers)).toEqual(["pb1", "perso"]);
  });

  it("@partbg noclear=1 : pas de backlay préalable", () => {
    const state = runAll(`
@bg storage=fonda time=100
@bg storage=fondb
@trans rule=crossfade time=100 noback=1
@partbg storage=panneau srcleft=0 srctop=0 width=400 height=300 center=300 vcenter=288 index=1000 noclear=1 time=100
`);
    expect(state.fore.background).toBe("fonda");
  });
});

describe("parser — déclencheur de transition implicite", () => {
  const first = (source: string) => parse(lex(source)).pages[0]!.instructions[0]!;

  it("time=0 explicite marque la transition ; time absent sans rule ne la marque pas", () => {
    expect(first("@bg storage=a time=0")).toMatchObject({ time: 0, zeroTimeTrans: true });
    expect(first("@bg storage=a")).not.toHaveProperty("zeroTimeTrans");
  });

  it("rule ou vague sans time : durée par défaut du moteur", () => {
    expect(first("@bg storage=a rule=crossfade")).toMatchObject({ time: 800 });
    expect(first("@fg storage=a vague=64")).toMatchObject({ time: 300 });
  });

  it("partbgid= sur @fg/@chgfg : preback=false (surcharge partbgplugin.tjs)", () => {
    expect(first("@fg storage=a partbgid=pb1 time=100")).toMatchObject({ preback: false });
    expect(first("@chgfg storage=a partbg=fond time=100")).toMatchObject({ preback: false });
    expect(first("@fg storage=a time=100")).not.toHaveProperty("preback");
  });
});
