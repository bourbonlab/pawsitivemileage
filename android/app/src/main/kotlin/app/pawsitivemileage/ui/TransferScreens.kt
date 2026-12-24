package app.pawsitivemileage.ui

import android.net.Uri
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Row
import androidx.compose.material3.Button
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.unit.dp
import app.pawsitivemileage.api.generated.models.ImportResult
import app.pawsitivemileage.data.Attachment
import app.pawsitivemileage.data.ExportKind
import app.pawsitivemileage.data.GarageVehicle
import app.pawsitivemileage.data.ImportType
import app.pawsitivemileage.data.Transfers
import app.pawsitivemileage.media.Attachments
import app.pawsitivemileage.ui.components.Choice
import app.pawsitivemileage.ui.components.ErrorText
import app.pawsitivemileage.ui.components.Field
import app.pawsitivemileage.ui.components.Panel
import app.pawsitivemileage.ui.components.ScrollScreen
import kotlinx.coroutines.launch
import java.io.File
import java.time.LocalDate

private const val OFFLINE_TRANSFER = "You're offline. This needs a connection."

/** An optional ISO date as typed: empty means no limit, anything unreadable is refused */
fun optionalDate(text: String): Result<String?> =
    if (text.isBlank()) Result.success(null)
    else runCatching { LocalDate.parse(text.trim()).toString() }.recoverCatching { throw IllegalArgumentException("Dates must be YYYY-MM-DD, or empty") }

/** Download the records as CSV, or a PDF report, for a date range */
@Composable
fun ExportScreen(vehicle: GarageVehicle, transfers: Transfers, onBack: () -> Unit) {
    var start by remember { mutableStateOf(LocalDate.now().minusYears(1).toString()) }
    var end by remember { mutableStateOf(LocalDate.now().toString()) }
    var busy by remember { mutableStateOf<ExportKind?>(null) }
    var message by remember { mutableStateOf<String?>(null) }
    var problem by remember { mutableStateOf<String?>(null) }
    val scope = rememberCoroutineScope()
    val context = LocalContext.current
    val saveAs = rememberSaveAs { saved -> if (!saved) message = null }

    fun export(kind: ExportKind, then: (File) -> Unit) = scope.launch {
        busy = kind
        problem = null
        message = null
        runCatching { transfers.export(vehicle, kind, optionalDate(start).getOrThrow(), optionalDate(end).getOrThrow()) }
            .onSuccess { exported ->
                message = exported.records?.let { "$it ${if (it == 1) "record" else "records"} exported" } ?: "Report ready"
                then(exported.file)
            }
            .onFailure { problem = friendlyError(it, OFFLINE_TRANSFER) }
        busy = null
    }

    ScrollScreen("Export", onBack) {
        Text(vehicle.nickname, style = MaterialTheme.typography.titleMedium)
        Field(start, { start = it }, "From (YYYY-MM-DD, empty for the beginning)")
        Field(end, { end = it }, "To (YYYY-MM-DD, empty for today)")
        problem?.let { ErrorText(it) }
        message?.let { Text(it) }
        ExportKind.entries.forEach { kind ->
            Panel {
                Text(kind.title, style = MaterialTheme.typography.titleSmall)
                Text(kind.description, style = MaterialTheme.typography.bodyMedium)
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    Button(enabled = busy == null, onClick = { export(kind, saveAs) }) { Text(if (busy == kind) "Preparing…" else "Save") }
                    OutlinedButton(enabled = busy == null, onClick = { export(kind) { context.share(it) } }) { Text("Share") }
                }
            }
        }
    }
}

/** Import a CSV exported from Fuelly, or recalculate every fill-up's metrics */
@Composable
fun ImportScreen(vehicle: GarageVehicle, transfers: Transfers, attachments: Attachments, onBack: () -> Unit) {
    var type by remember { mutableStateOf(ImportType.FUELUPS) }
    var csv by remember { mutableStateOf<Attachment?>(null) }
    var result by remember { mutableStateOf<ImportResult?>(null) }
    var problem by remember { mutableStateOf<String?>(null) }
    var recalculated by remember { mutableStateOf<String?>(null) }
    var busy by remember { mutableStateOf(false) }
    val scope = rememberCoroutineScope()

    fun run(action: suspend () -> Unit) = scope.launch {
        busy = true
        problem = null
        runCatching { action() }.onFailure { problem = friendlyError(it, OFFLINE_TRANSFER) }
        busy = false
    }
    val picker = rememberLauncherForActivityResult(ActivityResultContracts.OpenDocument()) { uri: Uri? ->
        uri?.let { run { result = null; csv?.let { old -> File(old.path).delete() }; csv = attachments.importCsv(it) } }
    }

    ScrollScreen("Import and recalculate", onBack) {
        Text(vehicle.nickname, style = MaterialTheme.typography.titleMedium)
        problem?.let { ErrorText(it) }
        Panel {
            Text("Import from Fuelly", style = MaterialTheme.typography.titleSmall)
            Text("Add your history from a CSV file exported from Fuelly. Entries you already have are skipped.", style = MaterialTheme.typography.bodyMedium)
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically) {
                Choice(type, ImportType.entries, { it.label }, enabled = !busy) { type = it }
                // Phones report CSV files under several types, so any file can be chosen
                OutlinedButton(enabled = !busy, onClick = { picker.launch(arrayOf("*/*")) }) { Text(if (csv == null) "Choose file" else "Change file") }
            }
            csv?.let { file ->
                Text(file.name, style = MaterialTheme.typography.bodyMedium)
                Button(enabled = !busy, onClick = {
                    run {
                        result = transfers.importCsv(vehicle.vehicleId, type, file)
                        File(file.path).delete()
                        csv = null
                    }
                }) { Text(if (busy) "Importing…" else "Import") }
            }
            result?.let { r ->
                HorizontalDivider()
                Text("${r.imported} of ${r.totalRows} rows imported", style = MaterialTheme.typography.titleSmall)
                Text("Skipped: ${r.skipped} · Duplicates: ${r.duplicates}", style = MaterialTheme.typography.bodyMedium)
                r.errors.take(10).forEach { ErrorText(it) }
                if (r.errors.size > 10) ErrorText("…and ${r.errors.size - 10} more")
            }
        }
        Panel {
            Text("Recalculate metrics", style = MaterialTheme.typography.titleSmall)
            Text("Works out MPG, distances and costs again for every fill-up.", style = MaterialTheme.typography.bodyMedium)
            OutlinedButton(enabled = !busy, onClick = { run { recalculated = null; recalculated = "Recalculated ${transfers.recalculate(vehicle.vehicleId)} fill-ups" } }) { Text("Recalculate") }
            recalculated?.let { Text(it) }
        }
    }
}
