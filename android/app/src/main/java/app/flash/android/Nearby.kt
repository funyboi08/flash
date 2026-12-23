package app.flash.android

import android.Manifest
import android.annotation.SuppressLint
import android.bluetooth.BluetoothManager
import android.bluetooth.le.ScanCallback
import android.bluetooth.le.ScanFilter
import android.bluetooth.le.ScanResult
import android.bluetooth.le.ScanSettings
import android.content.Context
import android.content.pm.PackageManager
import android.os.Build
import android.os.ParcelUuid
import kotlinx.coroutines.awaitCancellation
import kotlinx.coroutines.delay

/**
 * Hears computers over Bluetooth. They say their Wi-Fi address, so this works even where
 * the Wi-Fi keeps devices from finding each other. Files never travel this way.
 */
object Nearby {
    /** Before Android 12 this needed the location permission, which is too much to ask for. */
    val possible = Build.VERSION.SDK_INT >= Build.VERSION_CODES.S

    fun allowed(context: Context) = possible &&
        context.checkSelfPermission(Manifest.permission.BLUETOOTH_SCAN) == PackageManager.PERMISSION_GRANTED

    /** Listens until cancelled. Waits quietly while Bluetooth is off or not allowed. */
    @SuppressLint("MissingPermission") // allowed() checks it
    suspend fun listen(context: Context, onBeacon: (Beacon) -> Unit) {
        val callback = object : ScanCallback() {
            override fun onScanResult(type: Int, result: ScanResult) {
                result.scanRecord?.serviceUuids?.firstNotNullOfOrNull { Beacon.from(it.uuid) }?.let(onBeacon)
            }
        }
        val filter = ScanFilter.Builder().setServiceUuid(ParcelUuid(Beacon.PREFIX), ParcelUuid(Beacon.MASK)).build()
        val settings = ScanSettings.Builder().setScanMode(ScanSettings.SCAN_MODE_LOW_LATENCY).build()
        while (true) {
            val scanner = if (allowed(context)) context.getSystemService(BluetoothManager::class.java)?.adapter?.bluetoothLeScanner else null
            if (scanner == null || runCatching { scanner.startScan(listOf(filter), settings, callback) }.isFailure) { delay(3000); continue }
            try { awaitCancellation() } finally { runCatching { scanner.stopScan(callback) } }
        }
    }
}
