package app.pawsitivemileage.data

import app.pawsitivemileage.api.ApiClient
import app.pawsitivemileage.api.call
import app.pawsitivemileage.api.generated.models.DateRange
import app.pawsitivemileage.api.generated.models.ImportRequest
import app.pawsitivemileage.api.generated.models.ImportResult
import app.pawsitivemileage.api.generated.models.UploadType
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import okhttp3.OkHttpClient
import okhttp3.Request
import java.io.File
import java.io.IOException

enum class ExportKind(val title: String, val description: String, val fileKind: String, val extension: String) {
    FILLUPS("Fill-ups CSV", "Every fill-up with its calculated metrics", "fillups", "csv"),
    MAINTENANCE("Maintenance CSV", "Every maintenance record", "maintenance", "csv"),
    REPORT("PDF report", "A page with the totals and charts", "report", "pdf"),
}

/** The files Fuelly exports; `path` is the API's name for them */
enum class ImportType(val label: String, val path: String) { FUELUPS("Fuelups", "fuelups"), MAINTENANCE("Maintenance", "maintenance") }

/** An export downloaded to the device; `records` is null for the report */
data class Exported(val file: File, val records: Int?)

/** CSV and PDF exports, Fuelly imports, and recalculating metrics. All need a connection. */
class Transfers(
    private val api: () -> ApiClient,
    private val uploader: Uploader,
    private val outbox: Outbox,
    // Downloads come from presigned S3 URLs: a client without the API's sign-in token
    private val http: OkHttpClient = OkHttpClient(),
) {
    /** `start` and `end` are ISO dates; null means no limit on that side */
    suspend fun export(vehicle: GarageVehicle, kind: ExportKind, start: String?, end: String?): Exported {
        val exports = api().exports
        val (url, records) = when (kind) {
            ExportKind.FILLUPS -> call { exports.exportFillups(vehicle.vehicleId, start, end) }.`data`.let { it.downloadUrl to it.recordCount }
            ExportKind.MAINTENANCE -> call { exports.exportMaintenance(vehicle.vehicleId, start, end) }.`data`.let { it.downloadUrl to it.recordCount }
            ExportKind.REPORT -> call { exports.exportReport(vehicle.vehicleId, DateRange(start, end)) }.`data`.downloadUrl to null
        }
        val file = outbox.newFile("${slug(vehicle.nickname)}-${kind.fileKind}.${kind.extension}")
        withContext(Dispatchers.IO) {
            http.newCall(Request.Builder().url(url).build()).execute().use { response ->
                if (!response.isSuccessful) throw IOException("Download failed: HTTP ${response.code}")
                file.outputStream().use { out -> response.body!!.byteStream().copyTo(out) }
            }
        }
        return Exported(file, records)
    }

    suspend fun importCsv(vehicleId: String, type: ImportType, csv: Attachment): ImportResult {
        val key = uploader.upload(vehicleId, UploadType.CSV_IMPORT, csv)
        return call { api().imports.importCsv(vehicleId, type.path, ImportRequest(key)) }.`data`
    }

    /** Recalculate every fill-up's metrics; returns how many there were */
    suspend fun recalculate(vehicleId: String): Int = call { api().imports.recalculateMetrics(vehicleId) }.`data`.recalculatedCount

    companion object {
        /** A file name from a vehicle's nickname: "Dad's Truck" → "dad-s-truck" */
        fun slug(name: String) = name.lowercase().replace(Regex("[^a-z0-9]+"), "-").trim('-').ifEmpty { "vehicle" }
    }
}

/** The one file being saved or shared: each new one replaces the last, so copies of the data don't pile up */
class Outbox(private val dir: File) {
    fun newFile(name: String): File {
        clear()
        dir.mkdirs()
        return File(dir, name)
    }

    fun clear() {
        dir.listFiles()?.forEach { it.delete() }
    }
}
