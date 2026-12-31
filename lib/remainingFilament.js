'use strict';

/**
 * Estimates the remaining filament mass (remain_g) from the reported percentage and the nominal
 * spool weight, unless the printer reports remain_g itself.
 *
 * Spools without a Bambu RFID tag report no usable data (remain -1 and/or tray_weight 0). In that
 * case remain_g is set to null, so the value of a previous spool does not stay in the state.
 * Partial reports that contain neither indication leave remain_g untouched.
 *
 * @param {any} tray Tray object of the printer report (AMS slot or vt_tray), modified in place.
 */
function updateRemainingGrams(tray) {
    if (!tray || typeof tray !== 'object' || tray.remain_g != null) {
        return;
    }
    const hasPercent = tray.remain != null;
    const hasWeight = tray.tray_weight != null;
    const percent = Number(tray.remain);
    const nominal = Number(tray.tray_weight);
    const percentValid = hasPercent && percent >= 0 && percent <= 100;
    const weightValid = hasWeight && Number.isFinite(nominal) && nominal > 0;

    if (percentValid && weightValid) {
        tray.remain_g = Math.round((nominal * percent) / 100);
    } else if ((hasPercent && !percentValid) || (hasWeight && !weightValid)) {
        tray.remain_g = null;
    }
}

module.exports = { updateRemainingGrams };
