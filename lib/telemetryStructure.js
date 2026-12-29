'use strict';

/**
 * Arrange flat MQTT printer telemetry into user-friendly ioBroker folders.
 * Delta payloads must retain every key, including unknown future fields.
 * The control channel intentionally stays at <printer>.control for compatibility.
 */
const groups = {
    status: [
        'online',
        'state',
        'stg_cur',
        'gcode_state',
        'err',
        'ap_err',
        'fail_reason',
        'mc_err',
        'mc_print_error_code',
        'print_error',
        'mc_action',
        'mc_stage',
        'mc_print_stage',
        'mc_print_sub_stage',
        'print_real_action',
        'print_gcode_action',
        'print_type',
        'doorOpen',
        'home_flag',
        'hw_switch_state',
        'sdcard',
        'force_upgrade',
        'upgrade_state',
        'printer',
        'hms',
    ],
    print: [
        'file',
        'gcode_file',
        'gcode_file_prepare_percent',
        'gcode_start_time',
        'gcode_start_timeFormatted',
        'finishTime',
        'mc_remaining_time',
        'remain_time',
        'mc_percent',
        'percent',
        'prepare_per',
        'layer_num',
        'total_layer_num',
        'queue',
        'queue_est',
        'queue_number',
        'queue_sts',
        'queue_total',
        'job_id',
        'task_id',
        'subtask_id',
        'subtask_name',
        'plate_cnt',
        'plate_id',
        'plate_idx',
        'plate_type',
        'project_id',
        'design_id',
        'profile_id',
        'sequence_id',
        'batch_id',
        'print_time',
        'print_duration',
        'print_time_left',
        'job',
        'print',
    ],
    temperature: [
        'bed_temp',
        'bed_temper',
        'bed_target_temper',
        'nozzle_temper',
        'nozzle_target_temper',
        'chamber_temper',
        'chamber_temp',
        'temperature',
        'temp',
        'target_temp',
    ],
    fans: [
        'cooling_fan_speed',
        'heatbreak_fan_speed',
        'big_fan1_speed',
        'big_fan2_speed',
        'aux_part_fan',
        'fan_gear',
        'fan_speed',
    ],
    ams: ['ams', 'ams_status', 'ams_rfid_status', 'vir_slot', 'vt_tray'],
    camera: ['ipcam', 'xcam', 'xcam_status'],
    network: ['net', 'wifi_signal', 'mac', 'rtt', 'retrans'],
    device: [
        'device',
        'info',
        'model_id',
        'model',
        'ver',
        'version',
        'nozzle_diameter',
        'nozzle_type',
        'cfg',
        'cali_version',
        'canvas_id',
        'fun',
        'fun2',
        '3D',
        'care',
    ],
    lighting: ['lights_report', 'light_status'],
    maintenance: ['maintenance', 'service', 'calibration'],
};
const keyToGroup = new Map();
for (const [group, keys] of Object.entries(groups)) {
    for (const key of keys) {
        keyToGroup.set(key, group);
    }
}

/**
 * Convert a printer telemetry payload into grouped state objects.
 *
 * @param {object} payload MQTT printer report
 * @returns {object} Grouped telemetry payload
 */
function organizeTelemetry(payload) {
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
        return payload;
    }
    const result = {};
    const raw = {};
    for (const [key, value] of Object.entries(payload)) {
        if (key === 'control') {
            result.control = value;
            continue;
        }
        const group = keyToGroup.get(key);
        if (group) {
            result[group] ??= {};
            if (group === 'ams' && key === 'ams' && value && typeof value === 'object' && !Array.isArray(value)) {
                // The MQTT report nests the AMS-unit array inside print.ams.ams.
                // Keep the surrounding AMS metadata, but expose the units under
                // one stable folder instead of ams -> ams -> ams -> unit index.
                const { ams: units, ...amsMetadata } = value;
                Object.assign(result.ams, amsMetadata);
                if (units !== undefined) {
                    result.ams.units = units;
                }
            } else {
                result[group][key] = value;
            }
        } else {
            raw[key] = value;
        }
    }
    if (Object.keys(raw).length > 0) {
        result.raw = raw;
    }
    return result;
}
/**
 * Describes the AMS layout as "id:trays" per unit (e.g. "0:4|128:1"). The adapter writes the units
 * by position (ams.units.0, .1, …). When a unit disappears or another unit takes its position
 * (e.g. an AMS HT with one slot replaces an AMS with four), states of the old unit would remain.
 *
 * @param {unknown} units Reported AMS unit array (organized telemetry).
 * @returns {string | undefined} Layout signature, undefined if no unit array was reported.
 */
function amsUnitsLayout(units) {
    if (!Array.isArray(units)) {
        return undefined;
    }
    return units
        .map(unit => {
            const id = unit && typeof unit === 'object' && unit.id !== undefined ? String(unit.id) : '?';
            const trays = unit && typeof unit === 'object' && Array.isArray(unit.tray) ? unit.tray.length : 0;
            return `${id}:${trays}`;
        })
        .join('|');
}

/**
 * The whole ams.units branch is rebuilt whenever the layout changes, and once after the start.
 *
 * @param {string | undefined} layout Current layout from amsUnitsLayout.
 * @param {string | undefined} previousLayout Layout at the last check (undefined after the start).
 * @returns {boolean} True if ams.units should be deleted before writing the report.
 */
function amsUnitsNeedRebuild(layout, previousLayout) {
    return typeof layout === 'string' && layout !== previousLayout;
}

organizeTelemetry.amsUnitsLayout = amsUnitsLayout;
organizeTelemetry.amsUnitsNeedRebuild = amsUnitsNeedRebuild;
module.exports = organizeTelemetry;
