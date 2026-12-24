package app.pawsitivemileage.ui

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyListScope
import androidx.compose.foundation.lazy.items
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.ExtendedFloatingActionButton
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.PrimaryTabRow
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Tab
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.TopAppBar
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import app.pawsitivemileage.api.ApiClient
import app.pawsitivemileage.api.generated.models.Fillup
import app.pawsitivemileage.api.generated.models.FillupCreate
import app.pawsitivemileage.api.generated.models.MaintenanceCreate
import app.pawsitivemileage.api.generated.models.MaintenanceRecord
import app.pawsitivemileage.api.generated.models.Reminder
import app.pawsitivemileage.data.GarageVehicle
import app.pawsitivemileage.data.Loaded
import app.pawsitivemileage.data.OpKind
import app.pawsitivemileage.data.OpQueue
import app.pawsitivemileage.data.PendingOp
import app.pawsitivemileage.data.Records
import app.pawsitivemileage.ui.components.Choice
import app.pawsitivemileage.ui.components.ErrorText
import app.pawsitivemileage.ui.components.MapPin
import app.pawsitivemileage.ui.components.Panel
import app.pawsitivemileage.ui.components.TileMap
import kotlinx.coroutines.async
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.launch

/** Where the vehicle screen can lead */
class VehicleActions(
    val onAddFillup: () -> Unit,
    val onOpenFillup: (Fillup) -> Unit,
    val onAddMaintenance: () -> Unit,
    val onOpenMaintenance: (MaintenanceRecord) -> Unit,
    val onAnalytics: () -> Unit,
    val onExport: () -> Unit,
    val onImport: () -> Unit,
    val onSharing: () -> Unit,
    val onEditVehicle: () -> Unit,
    val onBack: () -> Unit,
)

/** A vehicle's records as shown on every tab; null lists haven't loaded yet */
private data class VehicleData(
    val fillups: List<Fillup>? = null,
    val maintenance: List<MaintenanceRecord>? = null,
    val reminders: List<Reminder> = emptyList(),
    val offlineSince: Long? = null,
    val error: String? = null,
)

/** A vehicle: its dash, fill-ups and maintenance, with entries queued on the device */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun VehicleScreen(vehicle: GarageVehicle, records: Records, queue: OpQueue, actions: VehicleActions) {
    val id = vehicle.vehicleId
    var tab by rememberSaveable { mutableIntStateOf(0) }
    var refresh by remember { mutableIntStateOf(0) }
    val pending by queue.pending(id).collectAsState(initial = emptyList())
    val scope = rememberCoroutineScope()
    var data by remember(id) { mutableStateOf(VehicleData(records.loadedFillups(id), records.loadedMaintenance(id))) }

    // Also when queued entries finish syncing (the queue shrinks)
    LaunchedEffect(id, refresh, pending.count { it.failure == null }) { data = load(records, id, data) }

    Scaffold(
        topBar = {
            TopAppBar(
                title = { Text(vehicle.nickname, maxLines = 1, overflow = TextOverflow.Ellipsis) },
                navigationIcon = { TextButton(onClick = actions.onBack) { Text("Back") } },
                actions = { MoreMenu(vehicle, actions) { refresh++ } },
            )
        },
        floatingActionButton = {
            when {
                tab != 2 && vehicle.canEditFuel -> ExtendedFloatingActionButton(onClick = actions.onAddFillup) { Text("Add fill-up") }
                tab == 2 && vehicle.canEditMaintenance -> ExtendedFloatingActionButton(onClick = actions.onAddMaintenance) { Text("Add maintenance") }
            }
        },
    ) { padding ->
        Column(Modifier.fillMaxSize().padding(padding)) {
            PrimaryTabRow(selectedTabIndex = tab) {
                listOf("Dash", "Fill-ups", "Maintenance").forEachIndexed { i, title -> Tab(selected = tab == i, onClick = { tab = i }, text = { Text(title) }) }
            }
            data.offlineSince?.let { Text(Format.offline(it), Modifier.padding(16.dp, 8.dp), style = MaterialTheme.typography.labelMedium) }
            val discard: (PendingOp) -> Unit = { op -> scope.launch { queue.discard(op.id) } }
            val pendingFuel = pending.filter { it.kind == OpKind.FILLUP_CREATE || it.kind == OpKind.FILLUP_RECEIPT }
            when (tab) {
                0 -> DashTab(data.fillups, data.reminders, data.error, onOpen = actions.onOpenFillup, onAllFillups = { tab = 1 }, onAllMaintenance = { tab = 2 })
                1 -> FillupsTab(data, pendingFuel, actions.onOpenFillup, discard)
                else -> MaintenanceTab(data, pending - pendingFuel.toSet(), actions.onOpenMaintenance, discard)
            }
        }
    }
}

private suspend fun load(records: Records, vehicleId: String, before: VehicleData): VehicleData = coroutineScope {
    val fillups = async { runCatching { records.fillups(vehicleId) } }
    val maintenance = async { runCatching { records.maintenance(vehicleId) } }
    val reminders = async { runCatching { records.reminders(vehicleId) } }
    val lists: List<Result<Loaded<*>>> = listOf(fillups.await(), maintenance.await())
    VehicleData(
        fillups = fillups.await().getOrNull()?.value ?: before.fillups,
        maintenance = maintenance.await().getOrNull()?.value ?: before.maintenance,
        reminders = reminders.await().getOrNull()?.value ?: before.reminders,
        offlineSince = lists.mapNotNull { it.getOrNull()?.offlineSince }.minOrNull(),
        error = lists.firstNotNullOfOrNull { it.exceptionOrNull() }?.let { friendlyError(it, OFFLINE_FILLUPS) },
    )
}

@Composable
private fun MoreMenu(vehicle: GarageVehicle, actions: VehicleActions, onRefresh: () -> Unit) {
    var open by remember { mutableStateOf(false) }
    @Composable
    fun Item(label: String, onClick: () -> Unit) = DropdownMenuItem(text = { Text(label) }, onClick = { open = false; onClick() })
    Box {
        TextButton(onClick = { open = true }) { Text("More") }
        DropdownMenu(open, onDismissRequest = { open = false }) {
            Item("Analytics", actions.onAnalytics)
            Item("Export", actions.onExport)
            if (vehicle.canImport) Item("Import and recalculate", actions.onImport)
            if (vehicle.isOwner) Item("Sharing", actions.onSharing)
            if (vehicle.isOwner) Item("Edit vehicle", actions.onEditVehicle)
            Item("Refresh", onRefresh)
        }
    }
}

@Composable
private fun FillupsTab(data: VehicleData, pending: List<PendingOp>, onOpen: (Fillup) -> Unit, onDiscard: (PendingOp) -> Unit) {
    var sort by remember { mutableStateOf(FILLUP_SORTS.first()) }
    var ascending by remember { mutableStateOf(false) }
    var map by rememberSaveable { mutableStateOf(false) }
    val fillups = data.fillups.orEmpty()
    if (map) {
        Column(Modifier.fillMaxSize()) {
            TextButton(onClick = { map = false }, Modifier.padding(horizontal = 8.dp)) { Text("Show list") }
            FillupMap(fillups, onOpen)
        }
        return
    }
    val sorted = remember(fillups, sort, ascending) { fillups.sortedBy(sort, ascending) }
    RecordList(
        data.error, data.fillups?.size, pending, onDiscard, emptyText = "No fill-ups yet.",
        header = {
            if (fillups.size > 1) item {
                SortRow(FILLUP_SORTS, sort, ascending, { s, a -> sort = s; ascending = a }) {
                    if (fillups.any { it.locationLat != null }) TextButton(onClick = { map = true }) { Text("Show map") }
                }
            }
        },
    ) {
        items(sorted, key = { it.fillupId }) { f -> FillupCard(f) { onOpen(f) } }
    }
}

@Composable
fun FillupCard(f: Fillup, onClick: () -> Unit) {
    RecordCard(
        title = Format.day(f.date),
        value = Format.mpg(f.mpg) + if (f.isPartialFill) " (partial)" else "",
        details = "${Format.miles(f.odometerReading)} · ${Format.gallons(f.gallonsAdded)} · ${Format.money(f.currencySpent)}",
        notes = listOfNotNull(f.stationName, fileCount(f.files().size), if (f.isBusiness) "Business" else null),
        onClick = onClick,
    )
}

@Composable
private fun MaintenanceTab(data: VehicleData, pending: List<PendingOp>, onOpen: (MaintenanceRecord) -> Unit, onDiscard: (PendingOp) -> Unit) {
    var sort by remember { mutableStateOf(MAINTENANCE_SORTS.first()) }
    var ascending by remember { mutableStateOf(false) }
    val records = data.maintenance.orEmpty()
    val sorted = remember(records, sort, ascending) { records.sortedBy(sort, ascending) }
    RecordList(
        data.error, data.maintenance?.size, pending, onDiscard, emptyText = "No maintenance yet.",
        header = {
            if (data.reminders.isNotEmpty()) item { RemindersCard(byUrgency(data.reminders)) }
            if (records.size > 1) item { SortRow(MAINTENANCE_SORTS, sort, ascending, { s, a -> sort = s; ascending = a }) }
        },
    ) {
        items(sorted, key = { it.recordId }) { m ->
            RecordCard(
                title = m.schemaName ?: m.customTypeName ?: "Maintenance",
                value = Format.money(m.cost),
                details = "${Format.day(m.datePerformed)} · ${Format.miles(m.odometerAtService)}",
                notes = listOfNotNull(m.stationName, fileCount(m.files().size)),
            ) { onOpen(m) }
        }
    }
}

/** One tab's list: queued entries, then the records. `count` is null until they've loaded. */
@Composable
private fun RecordList(
    error: String?,
    count: Int?,
    pending: List<PendingOp>,
    onDiscard: (PendingOp) -> Unit,
    emptyText: String,
    header: LazyListScope.() -> Unit,
    rows: LazyListScope.() -> Unit,
) {
    // The bottom padding keeps the last row clear of the Add button
    LazyColumn(Modifier.fillMaxSize(), contentPadding = PaddingValues(16.dp, 16.dp, 16.dp, 96.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
        if (pending.isNotEmpty()) {
            item { Text("On this device", style = MaterialTheme.typography.titleSmall) }
            items(pending, key = { it.id }) { op -> PendingRow(op) { onDiscard(op) } }
            item { HorizontalDivider(Modifier.padding(vertical = 8.dp)) }
        }
        error?.let { item { ErrorText(it) } }
        header()
        rows()
        when {
            count == null && error == null -> item { Text("Loading…") }
            count == 0 && pending.isEmpty() -> item { Text(emptyText) }
        }
    }
}

@Composable
private fun <T> SortRow(fields: List<SortField<T>>, selected: SortField<T>, ascending: Boolean, onChange: (SortField<T>, Boolean) -> Unit, extra: @Composable () -> Unit = {}) {
    Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
        Choice(selected, fields, { it.label }) { onChange(it, if (it == selected) ascending else false) }
        TextButton(onClick = { onChange(selected, !ascending) }) { Text(if (ascending) "Ascending ↑" else "Descending ↓") }
        extra()
    }
}

@Composable
private fun RecordCard(title: String, value: String, details: String, notes: List<String>, onClick: () -> Unit) {
    Card(Modifier.fillMaxWidth().clickable(onClick = onClick)) {
        Column(Modifier.padding(12.dp)) {
            Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                Text(title, Modifier.weight(1f), style = MaterialTheme.typography.titleSmall)
                Text(value)
            }
            Text(details, style = MaterialTheme.typography.bodyMedium)
            if (notes.isNotEmpty()) Text(notes.joinToString(" · "), style = MaterialTheme.typography.bodySmall)
        }
    }
}

/** Fill-ups on a map, one pin per place; choosing a pin shows the newest fill-up there */
@Composable
private fun FillupMap(fillups: List<Fillup>, onOpen: (Fillup) -> Unit) {
    // Coordinates within about 100 m count as the same place
    val places = remember(fillups) {
        fillups.filter { it.locationLat != null && it.locationLng != null }
            .groupBy { "%.3f,%.3f".format(it.locationLat, it.locationLng) }.values.map { at -> at.sortedByDescending { it.date } }
    }
    if (places.isEmpty()) {
        Text("No fill-ups with a location.", Modifier.padding(16.dp))
        return
    }
    var selected by remember(places) { mutableStateOf<Int?>(null) }
    val pins = remember(places) { places.map { at -> MapPin(at.first().locationLat!!, at.first().locationLng!!, "${at.firstNotNullOfOrNull { it.stationName } ?: "Fill-up"}, ${at.size}") } }
    Box(Modifier.fillMaxSize()) {
        TileMap(pins, Modifier.fillMaxSize(), selected = selected) { selected = it }
        selected?.let { places[it] }?.let { at ->
            val f = at.first()
            Panel(Modifier.align(Alignment.BottomCenter).padding(16.dp, 16.dp, 16.dp, 88.dp).clickable { onOpen(f) }) {
                Text(f.stationName ?: "Fill-up", style = MaterialTheme.typography.titleSmall)
                Text("${Format.day(f.date)} · ${Format.price(f.pricePerGallon)}", style = MaterialTheme.typography.bodyMedium)
                Text("${Format.money(f.currencySpent)} · ${Format.gallons(f.gallonsAdded)}", style = MaterialTheme.typography.bodyMedium)
                if (at.size > 1) Text("Newest of ${at.size} fill-ups here", style = MaterialTheme.typography.bodySmall)
            }
        }
    }
}

@Composable
private fun RemindersCard(reminders: List<Reminder>) {
    Card(colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.tertiaryContainer), modifier = Modifier.fillMaxWidth()) {
        Column(Modifier.padding(12.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
            Text("Coming up", style = MaterialTheme.typography.titleSmall)
            reminders.forEach { r -> Text("${r.schemaName}: ${reminderText(r)}", style = MaterialTheme.typography.bodyMedium) }
        }
    }
}

/** "overdue by 300 mi", "in 12 days", or both */
fun reminderText(r: Reminder): String {
    val parts = listOfNotNull(
        r.mileageRemaining?.let { if (it < 0) "${Format.miles(-it)} overdue" else "in ${Format.miles(it)}" },
        r.daysRemaining?.let { val d = it.toLong(); if (d < 0) "${-d} days overdue" else "in $d days" },
    )
    return parts.joinToString(", ").ifEmpty { if (r.isOverdue) "overdue" else "due soon" }
}

/** What a queued entry is, in words */
fun describePending(op: PendingOp): String = when (op.kind) {
    OpKind.FILLUP_CREATE -> runCatching { ApiClient.json.decodeFromString(FillupCreate.serializer(), op.body) }.getOrNull()
        ?.let { "${Format.day(it.date)} · ${Format.miles(it.odometerReading)} · ${Format.gallons(it.gallonsAdded)} · ${Format.money(it.currencySpent)}" } ?: "Fill-up"
    OpKind.MAINTENANCE_CREATE -> runCatching { ApiClient.json.decodeFromString(MaintenanceCreate.serializer(), op.body) }.getOrNull()
        ?.let { "${it.customTypeName ?: "Maintenance"} · ${Format.day(it.datePerformed)} · ${Format.money(it.cost)}" } ?: "Maintenance"
    OpKind.FILLUP_RECEIPT -> "For a fill-up"
    OpKind.MAINTENANCE_RECEIPT -> "For a maintenance record"
} + fileCount(op.files.size)?.let { " · $it" }.orEmpty()

@Composable
private fun PendingRow(op: PendingOp, onDiscard: () -> Unit) {
    val failed = op.failure != null
    Card(
        Modifier.fillMaxWidth(),
        colors = if (failed) CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.errorContainer) else CardDefaults.cardColors(),
    ) {
        Column(Modifier.padding(12.dp)) {
            Text(describePending(op), style = MaterialTheme.typography.bodyMedium)
            Text(op.failure ?: "Waiting to sync", style = MaterialTheme.typography.bodySmall)
            if (failed) TextButton(onClick = onDiscard) { Text("Discard") }
        }
    }
}
