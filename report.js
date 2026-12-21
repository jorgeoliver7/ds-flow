// Informe de fin de turno: resume la partida en KPIs, lo que salió bien y mal, y lo exporta a CSV.
// No toca el DOM (salvo html(), que solo devuelve texto), así que se prueba en Node.
(function (root) {
  "use strict";

  const PROCS = { receive: "Zona de carros", induct: "Inducción", stow: "Stow", pick: "Pick", ps: "Problem solve" };
  const CYCLE = { dockInduct: "Muelle → inducción", inductStow: "Inducción → saca", stowPick: "Espera en saca → pick", pickOut: "Pick → salida" };
  const pct = (v, d = 0) => (v * 100).toFixed(d).replace(".", ",") + "%";
  const dec = (v, d = 1) => (v == null ? "—" : v.toFixed(d).replace(".", ","));
  // miles con punto también en 4 cifras (toLocaleString("es-ES") deja "8200")
  const n0 = (v) => String(Math.round(v)).replace(/\B(?=(\d{3})+(?!\d))/g, ".");
  const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));

  // opts.hourly: coste de una hora de trabajo por persona (€), para el coste del turno y por paquete
  function build(E, sc, opts) {
    const S = E.S, L = E.L, m = E.metrics(), q = m.quality, clock = E.clock;
    const hourly = (opts && opts.hourly) || (L.cost && L.cost.hourly) || 0;
    const fmt = (min) => (min < 90 ? Math.round(min) + " min" : (min / 60).toFixed(1).replace(".", ",") + " h");
    const sortEnd = S.sortDoneAt, cutoff = S.plan.cutoff;

    // UPH por persona de todo el turno: paquetes del proceso entre las horas-persona de su equipo
    const cfg = { receive: L.receive, induct: L.induct, stow: L.stow, pick: L.pick, ps: L.problem };
    const procs = Object.keys(PROCS).map((k) => {
      const hours = (S.procMin[k] || 0) / 60, units = S.totals[k] || 0, uph = hours > 0.2 ? units / hours : null;
      // problem solve depende de cuántas incidencias haya, así que no se compara con su objetivo
      return { key: k, name: PROCS[k], staff: S.staff[k], need: S.crewPlan ? S.crewPlan.staff[k] : null, units, hours, uph, target: cfg[k].uph, ratio: uph && k !== "ps" ? uph / cfg[k].uph : null };
    });
    const waves = m.waves.map((w) => {
      const pw = S.plan.waves.find((x) => x.n === w.n);
      return { n: w.n, routes: pw.routes.length, at: pw.at, deadline: w.deadline, depart: w.depart, late: w.late, done: w.done };
    });

    const kpis = [
      ["Volumen", n0(S.received), `de ${n0(S.plan.volume)} planificados${S.held ? ` · ${n0(S.held)} para la noche` : ""}`],
      ["Fin del sort", sortEnd == null ? "Sin terminar" : clock(sortEnd), sortEnd == null ? `corte ${clock(cutoff)}` : sortEnd <= cutoff ? `${fmt(cutoff - sortEnd)} antes del corte` : `${fmt(sortEnd - cutoff)} después del corte`, sortEnd != null && sortEnd <= cutoff ? "ok" : "bad"],
      ["Rutas a tiempo", `${m.routesOnTime}/${m.routesTotal}`, m.routesLate ? `${m.routesLate} tarde` : "todas", m.routesLate ? "bad" : "ok"],
      ["Rollover", String(m.rollover), "paquetes para mañana", m.rollover ? "bad" : "ok"],
      ["Horas trabajadas", dec(m.laborHours), ["horas-persona", m.supportHours >= 0.1 ? `${dec(m.supportHours)} de apoyo tras el sort` : "", m.leadHours >= 0.1 ? `${dec(m.leadHours)} de supervisores y managers` : ""].filter(Boolean).join(" · ")],
      ["Paquetes / hora trabajada", m.pph == null ? "—" : String(Math.round(m.pph)), "clasificados"],
      ...(hourly ? [
        ["Coste del turno", n0(m.laborHours * hourly) + " €", `${dec(m.laborHours)} h a ${String(hourly).replace(".", ",")} €/h`],
        ["Coste por paquete", S.received ? (m.laborHours * hourly / S.received).toFixed(3).replace(".", ",") + " €" : "—", "horas trabajadas entre paquetes recibidos"],
      ] : []),
      ["Llenado de saca", m.bagFill == null ? "—" : pct(m.bagFill)],
      ["Missort", pct(q.missortRate, 2), `${q.missort} paquetes`, q.missortRate > 0.005 ? "warn" : "ok"],
      ["DPMO", n0(q.dpmo), "defectos por millón"],
      ["Problem solve", q.psAvg == null ? "—" : fmt(q.psAvg), `resolución media · ${q.writtenOff} de baja`],
      ["Fin del turno", S.endAt == null ? "En curso" : clock(S.endAt)],
    ];

    const good = [], bad = [];
    if (sortEnd != null) (sortEnd <= cutoff ? good : bad).push(sortEnd <= cutoff
      ? `El sort acabó a las ${clock(sortEnd)}, ${fmt(cutoff - sortEnd)} antes del corte.`
      : `El sort acabó a las ${clock(sortEnd)}, ${fmt(sortEnd - cutoff)} después del corte de las ${clock(cutoff)}.`);
    else bad.push(`El sort no llegó a terminar (corte a las ${clock(cutoff)}).`);
    // si el sort llegó tarde, quién marcó el ritmo: el proceso con menos capacidad nominal
    if (sortEnd == null || sortEnd > cutoff) {
      const capOf = (k) => (cfg[k].rate * S.staff[k]) / cfg[k].staff;
      const [slow, fast] = capOf("stow") <= capOf("induct") ? ["stow", "induct"] : ["induct", "stow"];
      bad.push(capOf(slow) === capOf(fast)
        ? `Inducción y stow iban justos: ${n0(capOf(slow))} paq/h cada uno con la plantilla del turno.`
        : `${PROCS[slow]} marcó el ritmo del sort: con ${S.staff[slow]} personas da ${n0(capOf(slow))} paq/h, frente a ${n0(capOf(fast))} de ${PROCS[fast].toLowerCase()}.`);
    }
    if (!m.routesLate && m.routesOut === m.routesTotal) good.push(`Las ${m.routesTotal} rutas salieron dentro de su ventana.`);
    for (const w of waves) if (w.late) bad.push(`Oleada ${w.n}: ${w.late} de ${w.routes} rutas salieron tarde (última a las ${clock(w.depart)}, límite ${clock(w.deadline)}).`);
    if (m.rollover) bad.push(`${m.rollover} paquete${m.rollover > 1 ? "s se quedan" : " se queda"} en la estación para mañana (rollover).`);
    else if (m.routesOut) good.push("Sin rollover: no se queda ningún paquete en la estación.");
    const byRatio = procs.filter((p) => p.ratio != null);
    for (const p of byRatio) if (p.ratio >= 0.95) good.push(`${p.name} trabajó al ${pct(p.ratio)} de su objetivo (${Math.round(p.uph)} de ${p.target} UPH).`);
    const worst = byRatio.slice().sort((a, b) => a.ratio - b.ratio)[0];
    // la UPH es por hora fichada: un proceso bajo suele significar esperas o gente de más
    if (worst && worst.ratio < 0.9) bad.push(`${worst.name} se quedó en el ${pct(worst.ratio)} de su objetivo (${Math.round(worst.uph)} de ${worst.target} UPH por hora fichada): hubo esperas o sobraba gente.`);
    if (q.missortRate <= 0.005) good.push(`Missort del ${pct(q.missortRate, 2)}, dentro del 0,5% objetivo.`);
    else bad.push(`Missort del ${pct(q.missortRate, 2)}, por encima del 0,5% objetivo.`);
    if (S.held) good.push(`${n0(S.held)} paquetes de la carga de la noche se descargaron y quedaron en la playa para el ciclo 1.`);
    if (q.writtenOff) bad.push(`${q.writtenOff} paquete${q.writtenOff > 1 ? "s dañados se dieron" : " dañado se dio"} de baja.`);
    // plantilla con la que empezó el turno frente a la mínima calculada para ese volumen
    const cp = S.crewPlan, s0 = S.staff0 || S.staff, SORT = ["receive", "induct", "stow", "ps"];
    if (cp) {
      const had = SORT.reduce((t, k) => t + s0[k], 0), dSort = had - cp.sort, dPick = s0.pick - cp.pick;
      if (dSort >= 2) bad.push(`Sobraban unas ${dSort} personas en el sort: con ${cp.sort} (inducción ${cp.staff.induct}, stow ${cp.staff.stow}) se llegaba al corte con margen.`);
      else if (dSort < 0) bad.push(`Faltaban ${-dSort} persona${dSort < -1 ? "s" : ""} en el sort: para este volumen hacían falta ${cp.sort} y se empezó con ${had}.`);
      else good.push(`La plantilla del sort (${had}) se ajustaba al volumen: la mínima para llegar al corte era ${cp.sort}.`);
      const pers = (n) => `${n} persona${n === 1 ? "" : "s"}`;
      if (dPick >= 2) bad.push(`En pick bastaba${cp.pick === 1 ? "" : "n"} ${pers(cp.pick)} y había ${s0.pick}.`);
      else if (dPick < 0) bad.push(`En pick hacían falta ${pers(cp.pick)} y había ${s0.pick}.`);
    }
    // personas: la mejor del turno y quién necesita seguimiento (comparadas con su propio equipo)
    let people = null;
    if (S.crew) {
      people = S.crew.stats({ receive: L.receive.uph, induct: L.induct.uph, stow: L.stow.uph, pick: L.pick.uph, ps: L.problem.uph }).filter((e) => e.hours > 0.5);
      const best = people.filter((e) => e.vsTeam != null).sort((a, b) => b.vsTeam - a.vsTeam)[0];
      if (best && best.vsTeam >= 1.05) good.push(`Mejor del turno: ${best.name} (${best.id}) en ${PROCS[best.primary].toLowerCase()}, al ${pct(best.vsTeam)} de la media de su equipo.`);
      const low = people.filter((e) => e.flag === "low"), qual = people.filter((e) => e.flag === "quality");
      if (low.length) bad.push(`${low.length} persona${low.length > 1 ? "s" : ""} por debajo del 90% de su equipo: ${low.map((e) => `${e.name} (${e.id})`).join(", ")}${low.filter((e) => e.tenure < 6).length * 2 > low.length ? ". La mayoría lleva menos de 6 meses" : ""}.`);
      if (qual.length) bad.push(`Missort por encima del 0,6% en ${qual.map((e) => `${e.name} (${e.id}, ${pct(e.missortRate, 2)})`).join(", ")}: conviene repasar el stow.`);
    }
    // high value: que ninguno se quede en la estación ni se pierda
    if (S.hv && S.hv.length) {
      const routed = (p) => p.where === "route" || p.where === "delivered";
      const left = S.hv.filter((p) => !routed(p) && p.where !== "writtenoff" && S.routes[p.route - 1].dispatched), lost = S.hv.filter((p) => p.where === "writtenoff");
      if (left.length) bad.push(`${left.length} high value se ${left.length > 1 ? "quedan" : "queda"} en la estación (rollover): ${left.map((p) => p.id).join(", ")}.`);
      if (lost.length) bad.push(`${lost.length} high value dado${lost.length > 1 ? "s" : ""} de baja por daños: ${lost.map((p) => p.id).join(", ")}.`);
      if (!left.length && !lost.length && S.over) good.push(`Los ${S.hv.length} high value del turno salieron a reparto en su furgoneta.`);
    }
    // marshals: si faltó alguno mientras hacía falta
    const nm = S.noMarshal || {}, gap = [["dock", "dock marshall", "los camiones tardaron más en atracar y descargaron más despacio"], ["yard", "yard marshall", "las furgonetas tardaron más en colocarse y en salir"]]
      .filter(([k]) => (nm[k] || 0) >= 5);
    for (const [k, name, why] of gap) bad.push(`Sin ${name} durante ${fmt(nm[k])}: ${why}.`);
    if (!gap.length && (L.docks.marshal || L.yard.marshal)) good.push("Dock marshall y yard marshall cubiertos durante todo su horario.");
    for (const ev of S.plan.events) {
      if (ev.type === "conveyor" && ev.state !== "pending") bad.push(`El conveyor estuvo parado ${ev.minutes} min desde las ${clock(ev.at)}.`);
    }
    for (const pt of S.plan.trucks) if (pt.eta !== pt.at) bad.push(`El camión ${pt.id} llegó ${pt.delay} min tarde (${clock(pt.eta)} en vez de ${clock(pt.at)}).`);

    // Hora a hora (desde que entra el equipo de noche): dónde se ganó y dónde se perdió tiempo en el sort
    const hours = E.hours ? E.hours().filter((h) => !h.live || S.over) : [];
    const sortHours = hours.filter((h) => h.sortOn && h.worked >= 40 && h.units.stow > 0 && h.to <= (sortEnd == null ? Infinity : sortEnd + 15));
    let prevUns = 0;
    const evo = sortHours.map((h) => { const grow = (h.unsorted || 0) - prevUns; prevUns = h.unsorted || 0; return { h, grow, ratio: h.uph.stow == null ? null : h.uph.stow / L.stow.uph }; });
    const span = (h) => `${h.name} (${clock(h.from)}–${clock(h.to)})`;
    // franja en la que más se acumuló sin clasificar con stow a buen ritmo: ahí faltaba gente en stow
    const pile = evo.filter((x) => x.ratio != null && x.ratio >= 0.9 && x.grow > 1500).sort((a, b) => b.grow - a.grow)[0];
    if (pile) bad.push(`En la ${span(pile.h)} se acumularon ${n0(pile.grow)} paquetes sin clasificar con stow a buen ritmo (${Math.round(pile.h.uph.stow)} UPH): en esa franja faltaba gente en stow. Mueve gente de carros o inducción a stow a esa hora en el plan por horas.`);
    // franja en la que stow rindió poco sin cola: esperaba paquetes, sobraba gente
    // (la 1ª hora no cuenta: al arrancar el conveyor va vacío y es normal que stow espere)
    const idle = evo.filter((x) => x.h.h > 0 && x.ratio != null && x.ratio < 0.85 && x !== pile).sort((a, b) => a.ratio - b.ratio)[0];
    if (idle) bad.push(`En la ${span(idle.h)} stow se quedó en el ${pct(idle.ratio)} de su objetivo (${Math.round(idle.h.uph.stow)} UPH): esperaba paquetes, así que en esa franja sobraba gente en stow y podía estar en carros o inducción.`);
    const doneSlots = S.plan.slots ? S.plan.slots.filter((x) => x.done && x.at <= (sortEnd ?? S.t)) : [];
    if (doneSlots.length) good.push(`El plan por horas cambió de puesto a ${doneSlots.reduce((n, x) => n + x.moves.reduce((a, mv) => a + mv.n, 0), 0)} personas a lo largo de la noche (${doneSlots.map((x) => clock(x.at)).join(", ")}).`);
    const best = evo.filter((x) => x.ratio != null).sort((a, b) => b.h.units.stow - a.h.units.stow)[0];
    if (best && best.ratio >= 0.95) good.push(`La mejor hora del sort fue la ${span(best.h)}: ${n0(best.h.units.stow)} paquetes a sacas con ${best.h.staff.stow} en stow (${Math.round(best.h.uph.stow)} UPH).`);

    const cycle = m.cycle.map((c) => ({ name: CYCLE[c.key], min: c.min }));
    // lo que el mapa de Cádiz necesita para seguir el día en la calle: paquetes que salieron y retraso medio de las oleadas
    const salidas = waves.filter((w) => w.depart != null);
    const reparto = {
      paquetes: S.over ? S.dispatched : S.plan.volume,
      retraso: salidas.length ? Math.round(salidas.reduce((a, w) => a + Math.max(0, w.depart - w.deadline), 0) / salidas.length) : 0,
      rollover: m.rollover,
      // minutos de retraso de cada oleada, para que en el mapa las furgonetas salgan a la misma hora
      oleadas: waves.map((w) => (w.depart == null ? "" : Math.max(0, Math.round(w.depart - w.deadline)))),
    };
    return { scenario: sc ? sc.name : "Turno", seed: sc ? sc.seed : null, over: S.over, now: clock(S.t), kpis, procs, waves, cycle, quality: q, good, bad, clock, people, reparto, hours, volume: S.plan.volume, cycle_: E.SH.cycle || null };
  }

  // Enlace al mapa de reparto en Cádiz con el resultado del turno: se abre simulando el reparto
  function mapaUrl(r, base = "mapa/") {
    const q = new URLSearchParams({ desde: "dsflow", turno: r.scenario, paquetes: r.reparto.paquetes, retraso: r.reparto.retraso, rollover: r.reparto.rollover, oleadas: r.reparto.oleadas.join(","), modo: "dia" });
    return base + "?" + q.toString();
  }

  // CSV para Excel en español: separador ";" y coma decimal
  function csv(r) {
    const rows = [["Sección", "Métrica", "Valor", "Detalle"]];
    rows.push(["Turno", "Escenario", r.scenario, r.seed == null ? "" : "semilla " + r.seed]);
    for (const [k, v, sub] of r.kpis) rows.push(["KPI", k, v, sub || ""]);
    for (const p of r.procs) rows.push(["Proceso", p.name, p.uph == null ? "" : Math.round(p.uph), `objetivo ${p.target} UPH · ${p.staff} personas (mínimo ${p.need == null ? "—" : p.need}) · ${p.units} paquetes`]);
    for (const w of r.waves) rows.push(["Oleada", "O" + w.n, r.clock(w.depart), `límite ${r.clock(w.deadline)} · ${w.late} de ${w.routes} rutas tarde`]);
    for (const h of r.hours || []) rows.push(["Hora", `${h.name} ${r.clock(h.from)}-${r.clock(h.to)}`, h.units.stow,
      `a sacas · ${h.uph.stow == null ? "—" : Math.round(h.uph.stow)} UPH stow · plantilla carros ${h.staff.receive}, inducción ${h.staff.induct}, stow ${h.staff.stow}, PS ${h.staff.ps} · inducidos ${h.units.induct} · pick ${h.units.pick} · clasificados ${h.sorted} (plan ${h.plan})`]);
    for (const c of r.cycle) rows.push(["Tiempo de ciclo", c.name, c.min == null ? "" : dec(c.min), "minutos"]);
    for (const g of r.good) rows.push(["Bien", "", g, ""]);
    for (const b of r.bad) rows.push(["A mejorar", "", b, ""]);
    const cell = (v) => { const s = String(v); return /[;"\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
    return "﻿" + rows.map((r) => r.map(cell).join(";")).join("\r\n") + "\r\n";
  }

  function html(r) {
    const k = r.kpis.map(([l, v, sub, cls]) => `<div class="ds-kpi"><span>${l}</span><strong class="${cls ? "is-" + cls : ""}">${esc(v)}</strong>${sub ? `<small>${esc(sub)}</small>` : ""}</div>`).join("");
    const procs = r.procs.map((p) => `<tr><td>${p.name}</td><td>${p.staff}</td><td>${p.need == null ? "—" : p.need}</td><td>${n0(p.units)}</td><td>${p.uph == null ? "—" : Math.round(p.uph)}</td><td>${p.target}</td>
      <td class="${p.ratio == null ? "" : p.ratio >= 0.95 ? "is-ok" : p.ratio >= 0.85 ? "is-warn" : "is-bad"}">${p.ratio == null ? "—" : pct(p.ratio)}</td></tr>`).join("");
    const waves = r.waves.map((w) => `<tr><td>O${w.n}</td><td>${w.routes}</td><td>${r.clock(w.at)}–${r.clock(w.deadline)}</td><td class="${w.late ? "is-bad" : "is-ok"}">${r.clock(w.depart)}</td><td>${w.late}</td></tr>`).join("");
    const list = (a, empty) => (a.length ? a.map((x) => `<li>${esc(x)}</li>`).join("") : `<li class="ds-hint">${empty}</li>`);
    const hrows = (r.hours || []).filter((h) => h.units.stow || h.units.induct || h.units.pick).map((h) => {
      const diff = h.sorted - h.plan, cls = !h.sortOn ? "" : diff >= -0.03 * r.volume ? "is-ok" : diff >= -0.1 * r.volume ? "is-warn" : "is-bad";
      return `<tr><td>${h.name} <small>${r.clock(h.from)}</small></td><td>${h.staff.receive} · ${h.staff.induct} · ${h.staff.stow} · ${h.staff.ps}</td><td>${n0(h.units.induct)}</td><td>${n0(h.units.stow)}</td>
        <td>${h.uph.stow == null ? "—" : Math.round(h.uph.stow)}</td><td>${n0(h.units.pick)}</td><td class="${cls}">${h.sortOn ? (diff > 0 ? "+" : diff < 0 ? "−" : "") + n0(Math.abs(diff)) : "—"}</td></tr>`;
    }).join("");
    return `
      <header class="ds-report-head">
        <div><p class="ds-eyebrow">Informe de fin de turno${r.over ? "" : " · provisional, " + r.now}</p><h2>${esc(r.scenario)}</h2></div>
      </header>
      <div class="ds-kpis ds-report-kpis">${k}</div>
      <div class="ds-report-cols">
        <section><h4>Lo que salió bien</h4><ul class="ds-report-list ds-report-good">${list(r.good, "Nada destacable")}</ul></section>
        <section><h4>Lo que hay que mejorar</h4><ul class="ds-report-list ds-report-bad">${list(r.bad, "Nada: turno limpio")}</ul></section>
      </div>
      <div class="ds-report-cols">
        <section class="ds-procs"><h4>Productividad del turno</h4><table><thead><tr><th>Proceso</th><th>Pers.</th><th title="Plantilla mínima calculada al empezar el turno">Mín.</th><th>Paquetes</th><th>UPH</th><th>Obj.</th><th>%</th></tr></thead><tbody>${procs}</tbody></table></section>
        <section class="ds-procs"><h4>Oleadas${r.cycle_ ? " · " + esc(r.cycle_) : ""}</h4><table><thead><tr><th>Oleada</th><th>Rutas</th><th>Ventana</th><th>Salida</th><th>Tarde</th></tr></thead><tbody>${waves}</tbody></table>
          <h4 style="margin-top:14px">Tiempo de ciclo</h4><ul class="ds-quality">${r.cycle.map((c) => `<li>${c.name}<b>${c.min == null ? "—" : dec(c.min) + " min"}</b></li>`).join("")}</ul></section>
      </div>
      ${hrows ? `<section class="ds-procs ds-report-hours"><h4>Hora a hora</h4><table><thead><tr><th>Hora</th><th title="Carros · inducción · stow · problem solve al empezar la hora">Plantilla C·I·S·PS</th><th>Inducidos</th><th>A sacas</th><th>UPH stow</th><th>Pick</th><th title="Clasificados al acabar la hora frente al plan">vs plan</th></tr></thead><tbody>${hrows}</tbody></table></section>` : ""}`;
  }

  const api = { build, csv, html, mapaUrl };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.DSReport = api;
})(typeof window !== "undefined" ? window : globalThis);
