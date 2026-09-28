'use strict';

const axios = require('axios');
const { KingborhBattery, KingborhHistory } = require('../../models/battery');
const { Cabinet, Station } = require('../../models/station');
const config = require('../../config');
const { success } = require('../../utils/response');
const { NotFoundError } = require('../../utils/errors');

const RATED_EOL_CYCLES = 800;
const HEALTH_HISTORY_POINTS = 200; // max chart data points returned

// Fetch latest slot state for all slots in a cabinet from the aggregator.
// Returns [] on error or when cabinet has no slot data yet.
const fetchCabinetSlots = async (cabinetId) => {
  try {
    const { data } = await axios.get(`${config.aggregator.baseUrl}/api/v1/cabinet-slots`, {
      params: { cabinet_id: cabinetId },
      headers: { 'X-Api-Key': config.aggregator.apiKey },
      timeout: 10000,
    });
    return Array.isArray(data?.data?.slots) ? data.data.slots : [];
  } catch {
    return [];
  }
};

// Fetch { stationId, oem } for a batch of cabinet_id strings, keyed by cabinet_id.
// stationId is Station's human-readable code (Station.station_id), not the Mongo _id.
const fetchCabinetMeta = async (cabinetIds) => {
  const ids = [...new Set(cabinetIds.filter(Boolean))];
  if (ids.length === 0) return new Map();
  const cabinets = await Cabinet.find({ cabinet_id: { $in: ids } })
    .populate('station_id', 'station_id')
    .lean();
  return new Map(
    cabinets.map((c) => [c.cabinet_id, { stationId: c.station_id?.station_id ?? null, oem: c.provider ?? null }])
  );
};

// Convert aggregator slot status string → superdash battery status label.
// soc=0 means "no data" (not genuinely empty), so only flag critical if soc is >0 and <10.
const slotStatusLabel = (status, soc) => {
  if (status === 'empty') return 'empty';
  if (status === 'fault') return 'faulty';
  if (soc > 0 && soc < 10) return 'critical';
  return 'ok';
};

// Format an aggregator SlotDoc into the superdash battery list shape.
const formatSlot = (slot, fault = null) => ({
  battery_id: slot.battery_no || null,
  status: slotStatusLabel(slot.status, slot.soc),
  soc: slot.soc > 0 ? slot.soc : 0,
  soh: null,
  fault_reason: fault?.reason ?? null,
  fault_advice: fault?.advice ?? null,
  slot_no: slot.slot_no,
  last_seen: slot.updated_at,
});

// Attach cabinet/station identity to a battery item — used only when a response
// spans multiple cabinets, so each item must carry its own cabinet reference.
const withCabinetFields = (item, cabinetId, meta = {}) => ({
  ...item,
  cabinet_id: cabinetId,
  station_id: meta.stationId ?? null,
  oem: meta.oem ?? null,
});

// Derive status label from raw battery fields
const batteryStatusLabel = (batteryStatus, soc) => {
  if (batteryStatus === 0) return 'faulty';
  if (soc === null || soc === undefined) return 'unknown';
  if (soc < 10) return 'critical';
  return 'ok';
};

// Map powerStatus integer to readable string
const powerStatusLabel = (ps) => {
  if (ps === 1) return 'charging';
  if (ps === 0) return 'idle';
  return null;
};

// Parse comma-separated cell voltages into a number array
const parseCellVoltages = (cellsV) => {
  if (!cellsV) return [];
  return cellsV
    .split(',')
    .map((v) => parseFloat(v))
    .filter((v) => !isNaN(v));
};

// Returns { reason, advice } or null when status is not faulty.
// soc: number (0–100) or null — used to give charge-state-appropriate advice when BMS data is absent.
const diagnoseFault = (status, bms, cellVoltages = [], soc = null) => {
  if (status !== 'faulty') return null;

  if (!bms) {
    let advice;
    if (soc != null && soc >= 80) {
      advice = 'Re-seat the battery (remove and reinsert the slot). Battery is fully charged so the fault is likely a BMS communication or hardware issue, not charge-related. If still faulty after 15 minutes, remove and inspect the connector pins, then retry.';
    } else if (soc != null && soc < 20) {
      advice = 'Re-seat the battery (remove and reinsert the slot). If still faulty after 15 minutes, remove and charge on a standalone charger — the low SOC may have triggered a protection cutoff.';
    } else {
      advice = 'Re-seat the battery (remove and reinsert the slot). If still faulty after 15 minutes, remove and charge on a standalone charger.';
    }
    return {
      reason: 'BMS data unavailable — fault flag set by cabinet hardware (no live cell readings for this cabinet model)',
      advice,
    };
  }

  const reasons = [];
  const advice = [];

  // 1. Explicit BMS fault flags
  if (Array.isArray(bms.fault_flags) && bms.fault_flags.length > 0) {
    reasons.push(`BMS fault codes: [${bms.fault_flags.join(', ')}]`);
    advice.push('Remove battery and perform a full charge cycle on a standalone charger. If fault codes persist after recharging, contact Kingborh support with the code numbers.');
  }

  // 2. Temperature
  const t1 = bms.t1 ?? null;
  const t2 = bms.t2 ?? null;
  const validTemps = [t1, t2].filter((t) => t != null && t !== 0);
  const maxTemp = validTemps.length ? Math.max(...validTemps) : null;
  const minTemp = validTemps.length ? Math.min(...validTemps) : null;
  if (maxTemp != null && maxTemp > 45) {
    reasons.push(`over-temperature: ${maxTemp.toFixed(1)}°C (limit 45°C)`);
    advice.push('Remove battery from cabinet immediately and let it cool in a ventilated area for at least 1 hour before reinserting. Check cabinet ventilation is not blocked.');
  } else if (minTemp != null && minTemp < 0) {
    reasons.push(`under-temperature: ${minTemp.toFixed(1)}°C`);
    advice.push('Allow battery to warm to ambient temperature (above 10°C) before reinserting into cabinet.');
  }

  // 3. Cell voltage imbalance
  const cells = cellVoltages.filter((v) => v > 0);
  if (cells.length > 1) {
    const minV = Math.min(...cells);
    const maxV = Math.max(...cells);
    const spreadMv = Math.round((maxV - minV) * 1000);
    if (spreadMv > 300) {
      const weakCell = cells.indexOf(minV) + 1;
      reasons.push(`cell imbalance: cell ${weakCell} at ${minV.toFixed(3)}V (spread ${spreadMv}mV)`);
      advice.push(`Perform a full charge cycle on a standalone charger to allow the BMS to balance the cells. If cell ${weakCell} remains low after 2 full cycles, retire this battery from service.`);
    }
  }

  // 4. Pack voltage anomaly
  if (bms.voltage_v != null && bms.voltage_v > 0) {
    if (bms.voltage_v < 48) {
      reasons.push(`low pack voltage: ${bms.voltage_v.toFixed(1)}V`);
      advice.push('Battery may be deeply discharged. Place on a standalone charger immediately — do not return to cabinet until fully charged. If voltage does not recover within 2 hours of charging, retire the battery.');
    } else if (bms.voltage_v > 75) {
      reasons.push(`high pack voltage: ${bms.voltage_v.toFixed(1)}V`);
      advice.push('Remove battery immediately and do not charge. Isolate the battery and contact hardware support — this may indicate a BMS regulation failure.');
    }
  }

  if (reasons.length > 0) {
    return { reason: reasons.join('; '), advice: advice.join(' ') };
  }

  // Fallback: BMS responded but all readings normal — likely transient or comms fault
  const tempStr = validTemps.length ? ` — cell ${t1 ?? '?'}°C, shell ${t2 ?? '?'}°C` : '';
  const spreadStr = cells.length > 1
    ? `, cell spread ${Math.round((Math.max(...cells) - Math.min(...cells)) * 1000)}mV`
    : '';
  return {
    reason: `BMS fault flag set, no anomaly in readings${tempStr}${spreadStr}`,
    advice: 'Re-seat the battery (remove and reinsert). Most transient and charger communication faults clear on re-seat. If still faulty after 15 minutes, perform a full standalone charge cycle.',
  };
};

// Fetch cycle count from aggregator — counts completed swaps where battery was borrowed
const fetchBatteryCycles = async (batteryId) => {
  try {
    const { data } = await axios.get(`${config.aggregator.baseUrl}/api/v1/battery-cycles`, {
      params: { battery_id: batteryId },
      headers: { 'X-Api-Key': config.aggregator.apiKey },
      timeout: 8000,
    });
    return data?.data?.cycles ?? 0;
  } catch {
    return 0;
  }
};

// Fetch BMS data from aggregator — queries Kingborh hardware for measured capacity.
// Returns null if the battery is not in the slot or the query fails.
const fetchBatteryBMS = async (cabinetId, slotNo) => {
  if (!cabinetId || !slotNo) return null;
  try {
    const { data } = await axios.get(`${config.aggregator.baseUrl}/api/v1/battery-bms`, {
      params: { cabinet_id: cabinetId, slot_no: slotNo },
      headers: { 'X-Api-Key': config.aggregator.apiKey },
      timeout: 10000,
    });
    return data?.data ?? null;
  } catch {
    return null;
  }
};

// Fetch swap count + recent swaps from aggregator for a battery serial
const fetchBatterySwaps = async (batteryId, limit = 20) => {
  try {
    const { data } = await axios.get(`${config.aggregator.baseUrl}/api/v1/battery-swaps`, {
      params: { battery_id: batteryId, limit },
      headers: { 'X-Api-Key': config.aggregator.apiKey },
      timeout: 8000,
    });
    return data?.data ?? { total: 0, swaps: [] };
  } catch {
    return { total: 0, swaps: [] };
  }
};

// Search all non-Kingborh aggregator cabinets for a slot containing this battery.
const findBatteryInSlots = async (batteryId) => {
  try {
    const { data: cabData } = await axios.get(`${config.aggregator.baseUrl}/api/v1/cabinets`, {
      params: { limit: 200, page: 1 },
      headers: { 'X-Api-Key': config.aggregator.apiKey },
      timeout: 8000,
    });
    const cabs = (cabData?.data ?? []).filter((c) => c.oem !== 'teltonika');
    const slotLists = await Promise.all(cabs.map((c) => fetchCabinetSlots(c.cabinet_id)));
    // A battery can appear in multiple slots if cabinet data is stale (moved but old slot not yet cleared).
    // Return the most recently updated occurrence so detail matches the current location.
    let bestSlot = null;
    for (const slotList of slotLists) {
      const slot = slotList.find((s) => s.battery_no === batteryId);
      if (slot && (!bestSlot || new Date(slot.updated_at) > new Date(bestSlot.updated_at))) {
        bestSlot = slot;
      }
    }
    return bestSlot;
  } catch {
    return null;
  }
};

// GET /batteries/:batteryId
const getBatteryDetail = async (req, res) => {
  const { batteryId } = req.params;

  // 1. Core battery document
  const battery = await KingborhBattery.findOne({ batteryId }).lean();
  if (!battery) {
    // Not a Kingborh battery — try aggregator slot data (Jinpeng, etc.)
    const slot = await findBatteryInSlots(batteryId);
    if (!slot) throw new NotFoundError(`Battery ${batteryId} not found`);
    const [swapData, bmsRaw, cyclesUsed] = await Promise.all([
      fetchBatterySwaps(batteryId, 20),
      fetchBatteryBMS(slot.cabinet_id, slot.slot_no),
      fetchBatteryCycles(batteryId),
    ]);
    // Guard against stale slot: only use BMS reading if it confirms the same battery.
    const bms = bmsRaw && (!bmsRaw.battery_id || bmsRaw.battery_id === batteryId) ? bmsRaw : null;
    // Same priority order as voltage/current/temp below: Kingborh's live BMS
    // query first, falling back to the aggregator's slot data (real per-cell
    // voltages Jinpeng reports — see jinpeng/mapper.go).
    const slotCellVoltages = Array.isArray(bms?.cell_voltages)
      ? bms.cell_voltages
      : Array.isArray(slot.cell_voltages) ? slot.cell_voltages : [];
    const slotStatus = slotStatusLabel(slot.status, slot.soc);
    const slotFault = diagnoseFault(slotStatus, bms, slotCellVoltages, slot.soc > 0 ? slot.soc : null);
    return success(res, {
      battery_id: slot.battery_no,
      status: slotStatus,
      battery_status_code: null,
      soc: slot.soc > 0 ? slot.soc : 0,
      // bms (Kingborh's live BMS query) takes priority when present, same as
      // before. Falls back to the aggregator's slot data — real voltage/
      // current/temperature Jinpeng already reports per-slot (see
      // jinpeng/mapper.go), previously discarded before it ever reached here.
      // Jinpeng reports one box-level temperature, not separate cell/shell
      // readings, so it maps to shell_temp_c; cell_temp_c stays bms-only.
      voltage_mv: bms?.voltage_v != null ? Math.round(bms.voltage_v * 1000) : slot.voltage_mv ?? null,
      current_ma: slot.current_ma ?? null,
      cell_temp_c: bms?.t1 ?? null,
      shell_temp_c: bms?.t2 ?? slot.temp_c ?? null,
      cell_voltages: slotCellVoltages,
      power_status: slot.status === 'charging' ? 'charging' : slot.status === 'full' ? 'idle' : null,
      cycles_used: cyclesUsed ?? null,
      cycles_remaining: cyclesUsed != null ? Math.max(0, RATED_EOL_CYCLES - cyclesUsed) : null,
      rated_eol_cycles: RATED_EOL_CYCLES,
      bms_cap: bms?.cap > 0 ? bms.cap : null,
      soh: null,
      fault_reason: slotFault?.reason ?? null,
      fault_advice: slotFault?.advice ?? null,
      swap_count: swapData.total,
      recent_swaps: swapData.swaps,
      location: {
        cabinet_id: slot.cabinet_id,
        cabinet_name: null,
        slot_no: slot.slot_no,
        station_id: null,
        station_name: null,
        station_status: null,
      },
      health_history: [],
      last_seen: slot.updated_at,
      created_at: null,
    });
  }

  // 2. Location: cabinet → station (run in parallel with history, swaps, cycles, bms)
  const [cabinetDoc, historyDocs, swapData, cyclesUsed, bmsData] = await Promise.all([
    battery.cabinetId ? Cabinet.findOne({ cabinet_id: battery.cabinetId }).lean() : null,
    KingborhHistory.aggregate([
      { $match: { 'slots.bid': batteryId } },
      { $sort: { snapshotTime: 1 } },
      { $project: { snapshotTime: 1, slots: { $filter: { input: '$slots', as: 's', cond: { $eq: ['$$s.bid', batteryId] } } } } },
    ]),
    fetchBatterySwaps(batteryId, 20),
    fetchBatteryCycles(batteryId),
    fetchBatteryBMS(battery.cabinetId, battery.slotNo),
  ]);

  // 3. Station info
  let stationDoc = null;
  if (cabinetDoc?.station_id) {
    stationDoc = await Station.findById(cabinetDoc.station_id).lean();
  }

  // 4. Sample history for the chart (evenly spaced, max HEALTH_HISTORY_POINTS)
  const rawHistory = historyDocs
    .filter((h) => h.slots?.length > 0)
    .map((h) => ({ at: h.snapshotTime, slot: h.slots[0] }));

  const step = Math.max(1, Math.ceil(rawHistory.length / HEALTH_HISTORY_POINTS));
  const healthHistory = rawHistory
    .filter((_, i) => i % step === 0)
    .map(({ at, slot }) => ({
      at,
      soc: slot.soc ?? null,
      battery_status: slot.battery_status ?? null,
      temp_c: slot.t ?? null,
      cell_temp_c: slot.cell_temp ?? null,
      voltage_mv: slot.v ?? null,
      current_ma: slot.i ?? null,
    }));

  // Use BMS cap if the reading is confirmed for this battery.
  // Verify battery_id matches — guards against stale location data (battery has moved slots).
  const bmsVerified = bmsData && (!bmsData.battery_id || bmsData.battery_id === batteryId) ? bmsData : null;
  const bmsCap = bmsVerified?.cap > 0 ? bmsVerified.cap : null;
  const cyclesSoH = cyclesUsed != null ? Math.max(0, Math.round((1 - cyclesUsed / RATED_EOL_CYCLES) * 100)) : null;
  const kbStatus = batteryStatusLabel(battery.batteryStatus, battery.soc);
  const kbCellVoltages = parseCellVoltages(battery.cellsV);
  const bmsForDiag = bmsVerified
    ? { ...bmsVerified, voltage_v: bmsVerified.voltage_v ?? (battery.v > 0 ? battery.v / 1000 : null) }
    : { voltage_v: battery.v > 0 ? battery.v / 1000 : null, t1: battery.cellTemp ?? null, t2: battery.shellTemp ?? null };
  const kbFault = diagnoseFault(kbStatus, bmsForDiag, kbCellVoltages, battery.soc);

  return success(res, {
    battery_id: battery.batteryId,
    status: kbStatus,
    battery_status_code: battery.batteryStatus,
    soc: battery.soc,
    voltage_mv: battery.v,
    current_ma: battery.i,
    cell_temp_c: battery.cellTemp,
    shell_temp_c: battery.shellTemp,
    cell_voltages: kbCellVoltages,
    power_status: powerStatusLabel(battery.powerStatus),
    cycles_used: cyclesUsed,
    cycles_remaining: Math.max(0, RATED_EOL_CYCLES - cyclesUsed),
    rated_eol_cycles: RATED_EOL_CYCLES,
    bms_cap: bmsCap,
    soh: cyclesSoH,
    fault_reason: kbFault?.reason ?? null,
    fault_advice: kbFault?.advice ?? null,
    swap_count: swapData.total,
    recent_swaps: swapData.swaps,
    location: cabinetDoc
      ? {
          cabinet_id: cabinetDoc.cabinet_id,
          cabinet_name: cabinetDoc.name,
          slot_no: battery.slotNo,
          station_id: stationDoc?._id ?? cabinetDoc.station_id,
          station_name: stationDoc?.name ?? null,
          station_status: stationDoc?.status ?? null,
        }
      : null,
    health_history: healthHistory,
    last_seen: battery.lastUpdate,
    created_at: battery.createdAt,
  });
};

const formatBattery = (b, soh = null, fault = null) => ({
  battery_id: b.batteryId,
  status: batteryStatusLabel(b.batteryStatus, b.soc),
  soc: b.soc,
  soh,
  fault_reason: fault?.reason ?? null,
  fault_advice: fault?.advice ?? null,
  slot_no: b.slotNo,
  last_seen: b.lastUpdate,
});

// Build a BMS object suitable for diagnoseFaultReason from a KB battery doc + BMS query result.
// Always returns an object — faulty batteries often report v=0, so we don't gate on voltage.
const buildBmsForDiag = (b, bms) => {
  if (bms) return { ...bms, voltage_v: bms.voltage_v ?? (b.v > 0 ? b.v / 1000 : null) };
  return { voltage_v: b.v > 0 ? b.v / 1000 : null, t1: b.cellTemp ?? null, t2: b.shellTemp ?? null };
};

// GET /batteries?cabinet_id=X&status=faulty&view=current|history&page=1&limit=20
//
// view=current (default): one battery per slot — the most recently seen occupant.
//   Kingborh: uses KingborhBattery for accurate status + fills empty slots from aggregator.
//   Other OEMs (Jinpeng etc.): reads from aggregator slot store.
// view=history: every battery ever recorded in the cabinet (Kingborh only).
const listBatteries = async (req, res) => {
  const { cabinet_id, status, view = 'current', page = 1, limit = 20 } = req.query;

  if (cabinet_id && view === 'current') {
    // Run KingborhBattery lookup, aggregator slot fetch, and cabinet/station lookup in parallel.
    const [kbBatteries, aggSlots, cabinetMetaMap] = await Promise.all([
      KingborhBattery.aggregate([
        { $match: { cabinetId: cabinet_id } },
        { $sort: { lastUpdate: -1 } },
        { $group: { _id: '$slotNo', battery: { $first: '$$ROOT' } } },
        { $replaceRoot: { newRoot: '$battery' } },
        { $sort: { slotNo: 1 } },
      ]),
      fetchCabinetSlots(cabinet_id),
      fetchCabinetMeta([cabinet_id]),
    ]);
    const meta = cabinetMetaMap.get(cabinet_id) ?? {};
    const cabinet = { cabinet_id, station_id: meta.stationId ?? null, oem: meta.oem ?? null };

    if (kbBatteries.length > 0) {
      let batteries;

      if (aggSlots.length > 0) {
        // Aggregator has real-time slot data → use it as authority for current occupancy.
        // KingborhBattery enriches with accurate battery_status/SOC.
        const kbByBatteryId = new Map(kbBatteries.map((b) => [b.batteryId, b]));
        const occupiedAgg = aggSlots.filter((s) => s.status !== 'empty' && s.battery_no);
        const bmsResults = await Promise.all(occupiedAgg.map((s) => fetchBatteryBMS(cabinet_id, s.slot_no)));
        const verifiedBms = bmsResults.map((r, i) =>
          r && (!r.battery_id || r.battery_id === occupiedAgg[i].battery_no) ? r : null
        );
        const caps = verifiedBms.map((r) => (r?.cap > 0 ? r.cap : 0));
        const maxCap = Math.max(0, ...caps);
        const sohs = caps.map((cap) => (maxCap > 0 && cap > 0 ? Math.min(100, Math.round((cap / maxCap) * 100)) : null));

        batteries = aggSlots.map((slot) => {
          if (slot.status === 'empty' || !slot.battery_no) {
            return { battery_id: null, status: 'empty', soc: null, soh: null, fault_reason: null, slot_no: slot.slot_no, last_seen: slot.updated_at };
          }
          const occIdx = occupiedAgg.findIndex((s) => s.slot_no === slot.slot_no);
          const soh = sohs[occIdx] ?? null;
          const bms = verifiedBms[occIdx] ?? null;
          const kb = kbByBatteryId.get(slot.battery_no);
          if (kb) {
            const kbStatus = batteryStatusLabel(kb.batteryStatus, kb.soc);
            return { ...formatBattery(kb, soh, diagnoseFault(kbStatus, buildBmsForDiag(kb, bms), parseCellVoltages(kb.cellsV), kb.soc)), slot_no: slot.slot_no };
          }
          const slotStatus = slotStatusLabel(slot.status, slot.soc);
          return { ...formatSlot(slot, diagnoseFault(slotStatus, bms, [], slot.soc > 0 ? slot.soc : null)), soh };
        });
      } else {
        // Cabinet feeds directly into KingborhBattery (not via aggregator) — use KB as-is.
        const bmsResults = await Promise.all(kbBatteries.map((b) => fetchBatteryBMS(b.cabinetId, b.slotNo)));
        const verifiedBms = bmsResults.map((r, i) =>
          r && (!r.battery_id || r.battery_id === kbBatteries[i].batteryId) ? r : null
        );
        const caps = verifiedBms.map((r) => (r?.cap > 0 ? r.cap : 0));
        const maxCap = Math.max(0, ...caps);
        const sohs = caps.map((cap) => (maxCap > 0 && cap > 0 ? Math.min(100, Math.round((cap / maxCap) * 100)) : null));
        batteries = kbBatteries.map((b, i) => {
          const kbStatus = batteryStatusLabel(b.batteryStatus, b.soc);
          return formatBattery(b, sohs[i], diagnoseFault(kbStatus, buildBmsForDiag(b, verifiedBms[i]), parseCellVoltages(b.cellsV), b.soc));
        });
      }

      if (status === 'faulty') batteries = batteries.filter((b) => b.status === 'faulty');

      return success(res, { cabinet, batteries, total: batteries.length, view: 'current' });
    }

    if (aggSlots.length > 0) {
      // Non-Kingborh path (cabinet not in KingborhBattery — Jinpeng, or Kingborh cabinets
      // whose data hasn't been written to superdash's DB). Show all slots including empty.
      let slots = status === 'faulty'
        ? aggSlots.filter((s) => s.status === 'fault')
        : aggSlots;
      return success(res, { cabinet, batteries: slots.map((s) => formatSlot(s)), total: slots.length, view: 'current' });
    }
    // No data at all — fall through to general path.
  }

  const filter = {};
  if (cabinet_id) filter.cabinetId = cabinet_id;
  if (status === 'faulty') filter.batteryStatus = 0;
  else if (status === 'ok') filter.batteryStatus = 100;

  if (view === 'current') {
    const batteries = await KingborhBattery.aggregate([
      { $match: filter },
      { $sort: { lastUpdate: -1 } },
      { $group: { _id: '$slotNo', battery: { $first: '$$ROOT' } } },
      { $replaceRoot: { newRoot: '$battery' } },
      { $sort: { slotNo: 1 } },
    ]);

    // Query BMS hardware for each occupied slot in parallel.
    // Only keep readings where the returned battery_id matches — guards against stale location data.
    const bmsResults = await Promise.all(
      batteries.map((b) => fetchBatteryBMS(b.cabinetId, b.slotNo))
    );
    const verifiedBms = bmsResults.map((r, i) =>
      r && (!r.battery_id || r.battery_id === batteries[i].batteryId) ? r : null
    );

    // Self-normalize: use the highest cap seen in this batch as the 100% baseline.
    // This works without knowing the rated capacity — the healthiest battery sets the scale.
    const caps = verifiedBms.map((r) => (r?.cap > 0 ? r.cap : 0));
    const maxCap = Math.max(0, ...caps);
    const sohs = caps.map((cap) => (maxCap > 0 && cap > 0 ? Math.min(100, Math.round((cap / maxCap) * 100)) : null));
    const cabinetMetaMap = await fetchCabinetMeta(batteries.map((b) => b.cabinetId));
    // A single cabinet_id filter → hoist cabinet identity to a shared top-level object.
    // Otherwise (fleet-wide query) results span multiple cabinets, so each item keeps its own.
    const cabinetMeta = cabinetMetaMap.get(cabinet_id) ?? {};
    const cabinet = cabinet_id ? { cabinet_id, station_id: cabinetMeta.stationId ?? null, oem: cabinetMeta.oem ?? null } : null;

    return success(res, {
      ...(cabinet ? { cabinet } : {}),
      batteries: batteries.map((b, i) => {
        const kbStatus = batteryStatusLabel(b.batteryStatus, b.soc);
        const item = formatBattery(b, sohs[i], diagnoseFault(kbStatus, buildBmsForDiag(b, verifiedBms[i]), parseCellVoltages(b.cellsV), b.soc));
        return cabinet ? item : withCabinetFields(item, b.cabinetId, cabinetMetaMap.get(b.cabinetId));
      }),
      total: batteries.length,
      view: 'current',
    });
  }

  // view=history
  const skip = (parseInt(page) - 1) * parseInt(limit);
  const [batteries, total] = await Promise.all([
    KingborhBattery.find(filter).sort({ lastUpdate: -1 }).skip(skip).limit(parseInt(limit)).lean(),
    KingborhBattery.countDocuments(filter),
  ]);
  const cabinetMetaMap = await fetchCabinetMeta(batteries.map((b) => b.cabinetId));
  const cabinet = cabinet_id ? { cabinet_id, station_id: cabinetMetaMap.get(cabinet_id)?.stationId ?? null, oem: cabinetMetaMap.get(cabinet_id)?.oem ?? null } : null;

  return success(res, {
    ...(cabinet ? { cabinet } : {}),
    batteries: batteries.map((b) => {
      const item = formatBattery(b, null, null);
      return cabinet ? item : withCabinetFields(item, b.cabinetId, cabinetMetaMap.get(b.cabinetId));
    }),
    total,
    page: parseInt(page),
    limit: parseInt(limit),
    view: 'history',
  });
};

module.exports = { getBatteryDetail, listBatteries };
