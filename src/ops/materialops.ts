// The material commands' calls against the design as it stands (upstream crates/engine/src/cmd/materials.rs,
// `physical_material` of cmd/inspect.rs, and `body_mass` and `physical_override` of cmd/component_properties.rs, at
// 0b976da3bc2406ccde5b057f049805e1a13a8ab6, `mass` of body.mass (#39806) at ca999a7d371d45aae4e5380d6d927442a1d949fd, MIT OR Apache-2.0, taken under MIT; see NOTICE and ATTRIBUTION.md): each
// checked, its bodies bound to the steps that made them, and answered. cadops.ts lands what comes back as one property
// step (materials.ts applies it); a call that changes nothing lands none.
//
// NuoCAD's own: `material.assign` takes `component` beside `bodies` (upstream's app selects the component's bodies and
// sends their names).

import { ROOT_COMPONENT } from "../log/document.js";
import { resolveComponent } from "./components.js";
import { clip, fail, ok, preview, type ErrorBase, type Result } from "./errors.js";
import { readCard, type MaterialCard } from "./materialCard.js";
import {
  addsMass, applyMaterialStep, cloneMaterials, givenTo, isBodyMass, isDensity, isOverride, MAX_BODY_MASS, MAX_DENSITY, MAX_OVERRIDE_MASS, MAX_OVERRIDE_REAL, MAX_USER_MATERIALS, materialLookParam,
  materialNamed, materialOf, materialReply, newMaterialName, sameMaterials, type DesignMaterial, type MaterialDecided, type MaterialRef, type MaterialReply, type MaterialStep, type PhysicalOverride,
} from "./materials.js";
import { validate } from "./schema.js";
import { MATERIAL_PARAMS } from "./material-params.js";
import type { ReplayState } from "./replay.js";

/** What a material command answers beside what every mutation does (OpResult.material). */
export type MaterialResult =
  | (MaterialReply & { readonly bodies?: readonly string[] })
  | { readonly deleted: string; readonly replaced_by: string | null; readonly bodies: readonly string[] }
  | { readonly bodies: readonly string[]; readonly material: string }
  | { readonly bodies: readonly string[]; readonly include: boolean; readonly mass?: number }
  | { readonly component: string; readonly mass: number | null };

/** A call ready to land: what the step records and what the call answers. `changes`: whether the design changes. */
export interface MaterialCall {
  readonly decided: MaterialDecided[MaterialStep];
  readonly reply: MaterialResult;
  readonly changes: boolean;
}

/** A refusal in upstream's words. */
export function materialRefused(id: string, pointer: string, reason: string, got?: unknown): ErrorBase {
  return {
    code: "BadParams",
    what: `${id}: ${clip(reason, 600)}`,
    fix: id.startsWith("material.") ? "change the arguments (material.list lists the materials)" : "change the arguments",
    recovery: "fix the arguments and retry; nothing was changed",
    sideEffects: "none",
    context: { id, pointer, reason: clip(reason, 600), ...(got !== undefined ? { got: preview(got) } : {}) },
  };
}

type State = Pick<ReplayState, "bodies" | "components" | "rootName" | "materials">;

/** Checks call `id` against `state`. `stepId`: the step it would land as; `closed`: whether a body encloses a volume. */
export function materialCall(id: MaterialStep, params: Readonly<Record<string, unknown>>, state: State, stepId: string, closed: (body: string) => boolean): Result<MaterialCall> {
  const shape = validate(id, MATERIAL_PARAMS[id], params);
  if (shape) return fail(shape);
  const t = state.materials;
  const no = (pointer: string, reason: string) => fail(materialRefused(id, pointer, reason, params[pointer.slice(1)]));
  const nameNow = (maker: string, was: string) => [...state.bodies].find(([, b]) => b.maker === maker)?.[0] ?? was;
  const land = <C extends MaterialStep>(command: C, decided: MaterialDecided[C], reply: (after: ReturnType<typeof cloneMaterials>) => MaterialResult): Result<MaterialCall> => {
    const next = cloneMaterials(t);
    applyMaterialStep(command, stepId, decided as unknown as Record<string, unknown>, next);
    return ok({ decided, reply: reply(next), changes: !sameMaterials(t, next) });
  };
  const bound = (names: readonly string[]) => {
    const seen = new Map<string, string>();
    for (const n of names) seen.set(state.bodies.get(n)!.maker, n);
    return [...seen].map(([maker, body]) => ({ maker, body }));
  };
  /** The design material `material` names. */
  const existing = (): DesignMaterial | null => {
    const ref = materialNamed(t, params["material"] as string);
    return ref && "step" in ref ? t.own.get(ref.step)! : null;
  };
  const notOwn = () => no("/material", `the design defines no material \`${String(params["material"])}\` (built-in materials cannot be changed)`);
  const known = (key: "material" | "replace"): MaterialRef | ErrorBase => materialNamed(t, params[key] as string) ?? materialRefused(id, `/${key}`, `unknown material \`${String(params[key])}\` (see material.list)`, params[key]);
  /** The bodies `component` names: its own, not those of the components inside it. */
  const ownBodies = (none: string): string[] | ErrorBase => {
    const c = resolveComponent(state, params["component"], "component");
    if ("error" in c) return materialRefused(id, "/component", c.error, params["component"]);
    const names = [...state.bodies].filter(([, b]) => b.component === c.id).map(([n]) => n);
    return names.length ? names : materialRefused(id, "/component", none, params["component"]);
  };
  /** `physical_card` read: undefined when it was not sent. */
  const card = (): { card: MaterialCard | null | undefined } | ErrorBase => {
    const v = params["physical_card"];
    if (v === undefined || v === null) return { card: v as null | undefined };
    const r = readCard(v);
    return "error" in r ? materialRefused(id, "/physical_card", r.error) : { card: r.card };
  };
  const badDensity = () => no("/density_g_cm3", `\`density_g_cm3\` must be a number above 0 and at most ${MAX_DENSITY}`);

  switch (id) {
    case "material.create": {
      const name = newMaterialName(t, params["name"]);
      if ("refused" in name) return no("/name", name.refused.expected);
      if (t.own.size >= MAX_USER_MATERIALS) return no("/", `a design defines at most ${MAX_USER_MATERIALS} materials`);
      const density = params["density_g_cm3"];
      if (!isDensity(density)) return badDensity();
      const look = materialLookParam(params, name.name, null);
      if ("refused" in look) return no(look.refused.pointer, look.refused.expected);
      const c = card();
      if ("code" in c) return fail(c);
      const made = { name: name.name, density, look: look.look ?? null, card: c.card ?? null };
      return land(id, made, () => materialReply(made));
    }
    case "material.edit": {
      const old = existing();
      if (!old) return notOwn();
      let name = old.name;
      if (params["name"] !== undefined && params["name"] !== null) {
        const n = newMaterialName(t, params["name"], old.id);
        if ("refused" in n) return no("/name", n.refused.expected);
        name = n.name;
      }
      const density = params["density_g_cm3"] === undefined ? old.density : params["density_g_cm3"];
      if (!isDensity(density)) return badDensity();
      // A colour named after the material keeps following its name.
      const current = old.look && old.look.name === old.name ? { ...old.look, name } : old.look;
      const look = materialLookParam(params, name, current);
      if ("refused" in look) return no(look.refused.pointer, look.refused.expected);
      const c = card();
      if ("code" in c) return fail(c);
      const now = { name, density, look: look.look === undefined ? current : look.look, card: c.card === undefined ? old.card : c.card };
      const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
      const set = Object.fromEntries(Object.entries(now).filter(([k, v]) => !same(v, old[k as keyof typeof now])));
      return land(id, { material: old.id, set }, (after) => ({ ...materialReply(now), bodies: givenTo(after, old.id).map((b) => nameNow(b.maker, b.body)).sort() }));
    }
    case "material.delete": {
      const old = existing();
      if (!old) return notOwn();
      const bodies = givenTo(t, old.id).map((b) => nameNow(b.maker, b.body)).sort();
      let replace: MaterialRef | null = null;
      if (params["replace"] !== undefined && params["replace"] !== null) {
        const r = known("replace");
        if ("code" in r) return fail(r);
        if ("step" in r && r.step === old.id) return no("/replace", "`replace` must be another material");
        replace = r;
      } else if (bodies.length) {
        const used = [...bodies.slice(0, 10).map((b) => `body \`${b}\``), ...(bodies.length > 10 ? [`${bodies.length - 10} more`] : [])];
        return no("/replace", `\`${old.name}\` is used by ${used.join(", ")}: give \`replace\` (a material for them)`);
      }
      return land(id, { material: old.id, replace }, () => ({ deleted: old.name, replaced_by: replace && materialOf(t, replace)!.name, bodies }));
    }
    case "material.assign": {
      const material = known("material");
      if ("code" in material) return fail(material);
      const given = params["bodies"] as string[] | null | undefined, component = params["component"] ?? undefined;
      if (given && component !== undefined) return no("/component", "give `bodies` or `component`, not both");
      let names = given ?? [];
      if (component !== undefined) {
        const own = ownBodies("this component has no bodies of its own: give the material to the components that hold them");
        if ("code" in own) return fail(own);
        names = own;
      }
      const missing = names.findIndex((n) => !state.bodies.has(n));
      if (missing >= 0) return fail(materialRefused(id, `/bodies/${missing}`, "`bodies` must list existing bodies", names[missing]));
      if (!names.length) return no("/bodies", "`bodies` must list existing bodies");
      const bodies = bound(names);
      return land(id, { material, bodies }, () => ({ bodies: bodies.map((b) => b.body), material: materialOf(t, material)!.name }));
    }
    case "body.mass": {
      const include = (params["include"] as boolean | null | undefined) ?? undefined;
      const mass = params["mass"] as number | null | undefined;
      if (mass !== undefined && mass !== null && !isBodyMass(mass)) return no("/mass", `\`mass\` must be a mass in kg above 0 and at most ${MAX_BODY_MASS}, or null`);
      if (include === undefined && mass === undefined) return no("/", "give `include` (false leaves the bodies out of the mass, true counts them), `mass` (kg, or null), or both");
      if (include === false && typeof mass === "number") return no("/mass", "a body left out of the mass (`include: false`) weighs nothing: it takes no `mass`");
      const body = params["body"] as string | null | undefined, list = params["bodies"] as string[] | null | undefined;
      const component = params["component"] ?? undefined;
      const given = [body ?? undefined, list ?? undefined, component].filter((x) => x !== undefined).length;
      if (given === 0) return no("/", "give `body`, `bodies` or `component`");
      if (given > 1) return no("/", "give one of `body`, `bodies` or `component`");
      if (typeof mass === "number" && body == null) return no("/mass", "give a `mass` with one `body`: each body is given its own");
      let names = body != null ? [body] : (list ?? []);
      if (component !== undefined) {
        const own = ownBodies("this component has no bodies of its own: set the components that hold them");
        if ("code" in own) return fail(own);
        names = own;
      }
      if (!names.length) return no("/bodies", "`bodies` is empty");
      const missing = names.find((n) => !state.bodies.has(n));
      if (missing !== undefined) return no(body != null ? "/body" : "/bodies", `no body \`${missing}\``);
      const bodies = bound(names);
      return land(id, { ...(include === undefined ? {} : { include }), ...(mass === undefined ? {} : { mass }), bodies }, (after) => {
        const first = bodies[0]!.maker, kg = after.given.get(first);
        return { bodies: bodies.map((b) => b.body), include: addsMass(after, first), ...(kg === undefined ? {} : { mass: kg }) };
      });
    }
    case "component.physical_override": {
      const c = resolveComponent(state, params["component"], "component");
      if ("error" in c) return no("/component", c.error);
      if (c.id === ROOT_COMPONENT) return no("/component", "the root design is not a component: move its bodies into a component to give them a mass override");
      const mass = params["mass"] ?? undefined, com = params["com"] ?? undefined, inertia = params["inertia"] ?? undefined;
      if (mass === undefined) {
        if (com !== undefined || inertia !== undefined) return no("/mass", "give `mass` with `com` or `inertia`");
        return land(id, { component: c.id, override: null }, () => ({ component: c.id, mass: null }));
      }
      const override = { mass, ...(com !== undefined ? { com } : {}), ...(inertia !== undefined ? { inertia } : {}) } as PhysicalOverride;
      if (!isOverride(override)) return no("/mass", `\`mass\` must be above 0 and at most ${MAX_OVERRIDE_MASS}, and \`com\` and \`inertia\` usable numbers of at most ${MAX_OVERRIDE_REAL} either way, with the inertia's first three above 0`);
      if (inertia === undefined && ![...state.bodies].some(([n, b]) => b.component === c.id && closed(n))) return no("/inertia", "this component has no closed body to work the inertia out from: give `inertia` too");
      return land(id, { component: c.id, override }, () => ({ component: c.id, mass: override.mass }));
    }
  }
}
