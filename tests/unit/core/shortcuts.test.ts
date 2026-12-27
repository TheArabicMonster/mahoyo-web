import { describe, it, expect } from "vitest";
import {
  actionForEvent,
  bindingFromEvent,
  cloneShortcuts,
  defaultShortcuts,
  formatBinding,
  matchesBinding,
  mergeShortcuts,
} from "@/core/shortcuts.js";

const bindings = defaultShortcuts();

describe("raccourcis (#177)", () => {
  it("laisse les touches de fonction au navigateur", () => {
    expect(bindings.saveMenu).toEqual(["s"]);
    expect(bindings.loadMenu).toEqual(["l"]);
    expect(bindings.quickSave).toEqual(["q"]);
    expect(bindings.fullscreen).toEqual(["g"]);
    expect(bindings.menu).toEqual(["Escape"]);
    expect(bindings.quit).toEqual([]);
  });

  it("trouve l'action d'une touche ou d'une combinaison", () => {
    expect(actionForEvent({ key: "s" }, bindings)).toBe("saveMenu");
    expect(actionForEvent({ key: "F4" }, bindings)).toBeNull();
    expect(actionForEvent({ key: "Escape" }, bindings)).toBe("menu");
    expect(actionForEvent({ key: "F11" }, bindings)).toBeNull();
    expect(actionForEvent({ key: "F4", altKey: true }, bindings)).toBeNull();
  });

  it("migre les anciennes préférences et respecte les touches déjà choisies", () => {
    const keys = mergeShortcuts(bindings, { saveMenu: ["g", "F2"], fullscreen: ["F4"], quickSave: ["F11"] });
    expect(keys.saveMenu).toEqual(["g"]);
    expect(keys.fullscreen).toEqual([]);
    expect(keys.quickSave).toEqual(["q"]);
    expect(actionForEvent({ key: "g" }, keys)).toBe("saveMenu");
    expect(actionForEvent({ key: "F2" }, { ...keys, saveMenu: ["F2"] })).toBeNull();
  });

  it("exige les modificateurs exacts", () => {
    expect(actionForEvent({ key: "s", shiftKey: true }, bindings)).toBeNull();
    expect(actionForEvent({ key: "F4", ctrlKey: true }, bindings)).toBeNull();
    expect(matchesBinding({ key: "F4", altKey: true }, "Alt+F4")).toBe(true);
    expect(matchesBinding({ key: "F4" }, "Alt+F4")).toBe(false);
  });

  it("normalise les liaisons capturées", () => {
    expect(bindingFromEvent({ key: "a" })).toBe("a");
    expect(bindingFromEvent({ key: "A", shiftKey: true })).toBe("a");
    expect(bindingFromEvent({ key: "F4" })).toBeNull();
    expect(bindingFromEvent({ key: "ArrowLeft", ctrlKey: true })).toBe("Ctrl+ArrowLeft");
    expect(bindingFromEvent({ key: "Alt" })).toBeNull();
  });

  it("formate les libellés", () => {
    expect(formatBinding("")).toBe("—");
    expect(formatBinding("s")).toBe("S");
    expect(formatBinding("F12")).toBe("F12");
    expect(formatBinding("Alt+F4")).toBe("Alt+F4");
  });

  it("fusionne et clone sans partager les tableaux", () => {
    const merged = mergeShortcuts(bindings, { saveMenu: ["x"] });
    expect(merged.saveMenu).toEqual(["x"]);
    expect(merged.loadMenu).toEqual(bindings.loadMenu);
    const copy = cloneShortcuts(merged);
    copy.saveMenu.push("y");
    expect(merged.saveMenu).toEqual(["x"]);
  });
});
