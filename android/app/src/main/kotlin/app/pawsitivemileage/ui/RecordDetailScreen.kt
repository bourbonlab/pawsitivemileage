package app.pawsitivemileage.ui

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.unit.dp
import app.pawsitivemileage.api.generated.models.Fillup
import app.pawsitivemileage.api.generated.models.MaintenanceRecord
import app.pawsitivemileage.ui.components.Caption
import app.pawsitivemileage.ui.components.MapPin
import app.pawsitivemileage.ui.components.ScrollScreen
import app.pawsitivemileage.ui.components.TileMap
import app.pawsitivemileage.ui.components.open
import coil3.compose.AsyncImage

/** `onEdit` is null for people who can only view the vehicle */
@Composable
fun FillupDetailScreen(f: Fillup, onEdit: (() -> Unit)?, onBack: () -> Unit) = RecordDetail(
    title = "Fill-up · ${Format.day(f.date)}",
    figures = listOfNotNull(
        "Odometer" to Format.miles(f.odometerReading),
        "Gallons" to Format.gallons(f.gallonsAdded),
        "Cost" to Format.money(f.currencySpent),
        "MPG" to Format.mpg(f.mpg),
        "Price" to Format.price(f.pricePerGallon),
        "Cost per mile" to Format.money(f.costPerMile),
        f.milesSinceLastFillup?.let { "Miles driven" to Format.miles(it) },
        f.daysSinceLastFillup?.let { "Days between" to Format.count(it) },
    ),
    badges = listOfNotNull(if (f.isPartialFill) "Partial fill" else null, if (f.isBusiness) "Business" else null),
    notes = f.notes, station = f.stationName, address = f.address, lat = f.locationLat, lng = f.locationLng, files = f.files(),
    onEdit = onEdit, onBack = onBack,
)

@Composable
fun MaintenanceDetailScreen(m: MaintenanceRecord, onEdit: (() -> Unit)?, onBack: () -> Unit) = RecordDetail(
    title = m.schemaName ?: m.customTypeName ?: "Maintenance",
    figures = listOf("Date" to Format.day(m.datePerformed), "Odometer" to Format.miles(m.odometerAtService), "Cost" to Format.money(m.cost)),
    badges = emptyList(),
    notes = m.notes, station = m.stationName, address = m.address ?: m.location, lat = m.locationLat, lng = m.locationLng, files = m.files(),
    onEdit = onEdit, onBack = onBack,
)

@Composable
private fun RecordDetail(
    title: String,
    figures: List<Pair<String, String>>,
    badges: List<String>,
    notes: String?,
    station: String?,
    address: String?,
    lat: Double?,
    lng: Double?,
    files: List<RecordFile>,
    onEdit: (() -> Unit)?,
    onBack: () -> Unit,
) {
    val context = LocalContext.current
    ScrollScreen(title, onBack, actions = { onEdit?.let { TextButton(onClick = it) { Text("Edit") } } }) {
        figures.chunked(2).forEach { pair ->
            Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                pair.forEach { (label, value) -> Figure(label, value, Modifier.weight(1f)) }
            }
        }
        if (badges.isNotEmpty()) Text(badges.joinToString(" · "), style = MaterialTheme.typography.labelLarge)
        notes?.takeIf { it.isNotBlank() }?.let {
            Caption("Notes")
            Text(it)
        }
        if (!station.isNullOrBlank() || !address.isNullOrBlank()) {
            Caption("Location")
            station?.takeIf { it.isNotBlank() }?.let { Text(it, style = MaterialTheme.typography.titleSmall) }
            address?.takeIf { it.isNotBlank() }?.let { Text(it) }
        }
        if (lat != null && lng != null) {
            TileMap(listOf(MapPin(lat, lng, station ?: "Location")), Modifier.fillMaxWidth().height(180.dp).clip(RoundedCornerShape(12.dp)), interactive = false)
        }
        if (files.isNotEmpty()) Caption(fileCount(files.size)!!)
        files.forEach { file ->
            val open = { file.url?.let(context::open); Unit }
            // Falls back to the name when the image can't be shown (offline, or a format the phone can't read)
            var failed by remember(file.key) { mutableStateOf(false) }
            if (file.isImage && !failed) {
                AsyncImage(
                    file.url, "${file.name} (opens full size)", contentScale = ContentScale.FillWidth, onError = { failed = true },
                    modifier = Modifier.fillMaxWidth().heightIn(min = 80.dp).clip(RoundedCornerShape(12.dp)).clickable(onClick = open),
                )
            } else {
                OutlinedButton(onClick = open, Modifier.fillMaxWidth()) { Text(file.name) }
            }
        }
    }
}
