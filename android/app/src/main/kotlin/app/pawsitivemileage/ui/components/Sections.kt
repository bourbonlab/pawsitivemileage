package app.pawsitivemileage.ui.components

import android.Manifest
import android.content.pm.PackageManager
import android.net.Uri
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Card
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.runtime.withFrameNanos
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.core.content.ContextCompat
import androidx.core.net.toUri
import app.pawsitivemileage.location.Locations
import app.pawsitivemileage.location.Place
import app.pawsitivemileage.media.Attachments
import app.pawsitivemileage.media.RECORD_FILE_TYPES
import app.pawsitivemileage.ui.FilesState
import app.pawsitivemileage.ui.MAX_RECORD_FILES
import app.pawsitivemileage.ui.PlaceFields
import coil3.compose.AsyncImage
import kotlinx.coroutines.launch
import java.io.File
import java.util.Locale

val DecimalKeyboard = KeyboardOptions(keyboardType = KeyboardType.Decimal)
val NumberKeyboard = KeyboardOptions(keyboardType = KeyboardType.Number)

@Composable
fun Field(value: String, onChange: (String) -> Unit, label: String, keyboard: KeyboardOptions = KeyboardOptions.Default, singleLine: Boolean = true) {
    OutlinedTextField(value, onChange, label = { Text(label) }, singleLine = singleLine, keyboardOptions = keyboard, modifier = Modifier.fillMaxWidth())
}

/**
 * "Use my location": asks for the location permission on first tap, then fills coordinates,
 * address and, when you've been near here before, the station name.
 */
@Composable
fun LocationSection(
    place: PlaceFields,
    onChange: (PlaceFields) -> Unit,
    locations: Locations,
    stationNear: (Place) -> String? = { null },
) {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    var busy by remember { mutableStateOf(false) }
    var problem by remember { mutableStateOf<String?>(null) }

    fun capture() {
        busy = true
        problem = null
        scope.launch {
            val found = runCatching { locations.current() }.getOrNull()
            busy = false
            if (found == null) {
                problem = "Couldn't get a location. Is location turned on?"
            } else {
                onChange(
                    place.copy(
                        lat = found.lat, lng = found.lng,
                        address = found.address ?: place.address,
                        station = place.station.ifBlank { stationNear(found).orEmpty() },
                    ),
                )
            }
        }
    }

    val permission = rememberLauncherForActivityResult(ActivityResultContracts.RequestMultiplePermissions()) { granted ->
        if (granted.values.any { it }) capture() else problem = "Location permission was not given"
    }

    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
        Text("Location", style = MaterialTheme.typography.titleSmall)
        Row(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically) {
            OutlinedButton(enabled = !busy, onClick = {
                val has = listOf(Manifest.permission.ACCESS_FINE_LOCATION, Manifest.permission.ACCESS_COARSE_LOCATION)
                    .any { ContextCompat.checkSelfPermission(context, it) == PackageManager.PERMISSION_GRANTED }
                if (has) capture() else permission.launch(arrayOf(Manifest.permission.ACCESS_FINE_LOCATION, Manifest.permission.ACCESS_COARSE_LOCATION))
            }) { Text(if (place.lat != null) "Update location" else "Use my location") }
            if (busy) CircularProgressIndicator(Modifier.height(24.dp))
            if (place.lat != null && !busy) TextButton(onClick = { onChange(place.copy(lat = null, lng = null, address = "")) }) { Text("Clear") }
        }
        if (place.lat != null) {
            Text("%.5f, %.5f".format(Locale.US, place.lat, place.lng), style = MaterialTheme.typography.bodySmall)
        }
        problem?.let { Text(it, color = MaterialTheme.colorScheme.error, style = MaterialTheme.typography.bodySmall) }
        Field(place.station, { onChange(place.copy(station = it)) }, "Station or shop")
        Field(place.address, { onChange(place.copy(address = it)) }, "Address")
    }
}

/** The photos and documents on a record: what it has, what will be removed, and new ones from the camera or files */
@Composable
fun FilesSection(state: FilesState, onChange: (FilesState) -> Unit, attachments: Attachments) {
    val scope = rememberCoroutineScope()
    val latest by rememberUpdatedState(state)
    var problem by remember { mutableStateOf<String?>(null) }
    var importing by remember { mutableStateOf(false) }
    // Survives the app being closed while the camera is open
    var cameraUri by rememberSaveable { mutableStateOf<String?>(null) }

    fun import(uris: List<Uri>) = scope.launch {
        problem = null
        importing = true
        val room = latest.room
        if (uris.size > room) problem = "A record can have at most $MAX_RECORD_FILES files"
        for (uri in uris.take(room)) {
            runCatching { attachments.import(uri) }
                .onSuccess { onChange(latest.copy(added = latest.added + it)); withFrameNanos {} }
                .onFailure { problem = it.message ?: "Couldn't use that file" }
        }
        importing = false
    }
    val camera = rememberLauncherForActivityResult(ActivityResultContracts.TakePicture()) { ok -> if (ok) cameraUri?.let { import(listOf(it.toUri())) } }
    val picker = rememberLauncherForActivityResult(ActivityResultContracts.OpenMultipleDocuments()) { uris -> import(uris) }

    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
        Text("Photos and documents", style = MaterialTheme.typography.titleSmall)
        state.existing.forEach { file ->
            val removed = file.key in state.removed
            FileRow(file.name, file.url.takeIf { file.isImage }, if (removed) "Deleted when you save" else null) {
                TextButton(onClick = { onChange(state.copy(removed = if (removed) state.removed - file.key else state.removed + file.key)) }) {
                    Text(if (removed) "Undo" else "Remove")
                }
            }
        }
        state.added.forEach { file ->
            FileRow(file.name, file.path.takeIf { file.contentType.startsWith("image/") }?.let(::File), "New") {
                TextButton(onClick = { File(file.path).delete(); onChange(state.copy(added = state.added - file)) }) { Text("Remove") }
            }
        }
        Row(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically) {
            val enabled = !importing && state.room > 0
            OutlinedButton(enabled = enabled, onClick = { attachments.newCameraUri().let { cameraUri = it.toString(); camera.launch(it) } }) { Text("Take photo") }
            OutlinedButton(enabled = enabled, onClick = { picker.launch(RECORD_FILE_TYPES) }) { Text("Choose files") }
            if (importing) CircularProgressIndicator(Modifier.size(24.dp))
        }
        problem?.let { Text(it, color = MaterialTheme.colorScheme.error, style = MaterialTheme.typography.bodySmall) }
    }
}

@Composable
private fun FileRow(name: String, image: Any?, note: String?, action: @Composable () -> Unit) {
    Card(Modifier.fillMaxWidth()) {
        Row(Modifier.padding(8.dp), horizontalArrangement = Arrangement.spacedBy(12.dp), verticalAlignment = Alignment.CenterVertically) {
            if (image != null) {
                AsyncImage(image, null, contentScale = ContentScale.Crop, modifier = Modifier.size(56.dp).clip(RoundedCornerShape(8.dp)))
            }
            Column(Modifier.weight(1f)) {
                Text(name, style = MaterialTheme.typography.bodyMedium, maxLines = 2, overflow = TextOverflow.Ellipsis)
                note?.let { Text(it, style = MaterialTheme.typography.labelMedium) }
            }
            action()
        }
    }
}

@Composable
fun ConfirmDialog(title: String, text: String, confirm: String, onConfirm: () -> Unit, onDismiss: () -> Unit) {
    AlertDialog(
        onDismissRequest = onDismiss,
        title = { Text(title) },
        text = { Text(text) },
        confirmButton = { TextButton(onClick = onConfirm) { Text(confirm) } },
        dismissButton = { TextButton(onClick = onDismiss) { Text("Cancel") } },
    )
}

/** Shown on a 409: someone else changed the record after it was loaded */
@Composable
fun ConflictDialog(onReload: () -> Unit) {
    AlertDialog(
        onDismissRequest = onReload,
        title = { Text("Changed somewhere else") },
        text = { Text("This record was changed after you opened it, so your edit wasn't saved. Reload to see the latest version, then make your change again.") },
        confirmButton = { TextButton(onClick = onReload) { Text("Reload") } },
    )
}
