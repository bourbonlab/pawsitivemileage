package app.pawsitivemileage.ui

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.PrimaryTabRow
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Switch
import androidx.compose.material3.Tab
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.TopAppBar
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import app.pawsitivemileage.api.ApiClient
import app.pawsitivemileage.api.call
import app.pawsitivemileage.api.generated.models.AdminSchemaActive
import app.pawsitivemileage.api.generated.models.AdminSchemaCreate
import app.pawsitivemileage.api.generated.models.AdminSchemaUpdate
import app.pawsitivemileage.api.generated.models.AdminSetAdmin
import app.pawsitivemileage.api.generated.models.AdminStats
import app.pawsitivemileage.api.generated.models.AdminUserStats
import app.pawsitivemileage.api.generated.models.MaintenanceSchema
import app.pawsitivemileage.ui.components.BarChart
import app.pawsitivemileage.ui.components.ChartPoint
import app.pawsitivemileage.ui.components.Choice
import app.pawsitivemileage.ui.components.ConfirmDialog
import app.pawsitivemileage.ui.components.ErrorText
import app.pawsitivemileage.ui.components.Field
import app.pawsitivemileage.ui.components.NumberKeyboard
import app.pawsitivemileage.ui.components.Panel
import app.pawsitivemileage.ui.theme.LocalDataColors
import kotlinx.coroutines.launch

private const val OFFLINE_ADMIN = "You're offline. Admin pages need a connection."
private val CATEGORIES = listOf("Engine", "Transmission", "Brakes", "Tires", "Fluids", "Electrical", "Body", "Other")

/** For administrators: users, maintenance types, and usage. The API checks the role on every call. */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun AdminScreen(api: ApiClient, onBack: () -> Unit) {
    var tab by rememberSaveable { mutableIntStateOf(0) }
    Scaffold(topBar = { TopAppBar(title = { Text("Admin") }, navigationIcon = { TextButton(onClick = onBack) { Text("Back") } }) }) { padding ->
        Column(Modifier.fillMaxSize().padding(padding)) {
            PrimaryTabRow(selectedTabIndex = tab) {
                listOf("Users", "Maintenance", "Usage").forEachIndexed { i, title -> Tab(tab == i, onClick = { tab = i }, text = { Text(title, maxLines = 1) }) }
            }
            when (tab) {
                0 -> UsersTab(api)
                1 -> SchemasTab(api)
                else -> UsageTab(api)
            }
        }
    }
}

@Composable
private fun UsersTab(api: ApiClient) {
    var users by remember { mutableStateOf<List<AdminUserStats>?>(null) }
    var search by remember { mutableStateOf("") }
    var problem by remember { mutableStateOf<String?>(null) }
    var changing by remember { mutableStateOf<AdminUserStats?>(null) }
    val scope = rememberCoroutineScope()
    suspend fun load() = runCatching { call { api.admin.adminListUsers() }.`data` }.onSuccess { users = it }.onFailure { problem = friendlyError(it, OFFLINE_ADMIN) }
    LaunchedEffect(Unit) { load() }

    val shown = users?.filter { it.displayName.contains(search.trim(), true) || it.email.contains(search.trim(), true) }
    LazyColumn(contentPadding = PaddingValues(16.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
        item { Field(search, { search = it }, "Search by name or email") }
        problem?.let { item { ErrorText(it) } }
        if (shown == null && problem == null) item { Text("Loading…") }
        if (shown?.isEmpty() == true) item { Text("No users found.") }
        items(shown.orEmpty(), key = { it.userId }) { user ->
            Panel {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Column(Modifier.weight(1f)) {
                        Text(user.displayName, style = MaterialTheme.typography.titleSmall)
                        Text(user.email, style = MaterialTheme.typography.bodyMedium)
                    }
                    Text("Admin", Modifier.padding(end = 8.dp), style = MaterialTheme.typography.labelMedium)
                    Switch(user.isAdmin, { changing = user }, Modifier.semantics { contentDescription = "Admin access for ${user.displayName}" })
                }
                Text(
                    "Vehicles: ${user.vehicleCount} · Fill-ups: ${user.fillupCount} · Last active: ${user.lastActive?.let { relativeDay(it) } ?: "never"}",
                    style = MaterialTheme.typography.bodySmall,
                )
            }
        }
    }
    changing?.let { user ->
        ConfirmDialog(
            title = if (user.isAdmin) "Remove admin access?" else "Give admin access?",
            text = "${user.displayName} (${user.email}) ${if (user.isAdmin) "can no longer manage users and maintenance types" else "will be able to manage users and maintenance types"}.",
            confirm = if (user.isAdmin) "Remove" else "Give access",
            onConfirm = {
                changing = null
                scope.launch {
                    problem = null
                    runCatching { call { api.admin.adminSetAdmin(user.userId, AdminSetAdmin(!user.isAdmin)) } }
                        .onSuccess { load() }.onFailure { problem = friendlyError(it, OFFLINE_ADMIN) }
                }
            },
            onDismiss = { changing = null },
        )
    }
}

/** The maintenance type form; the checks are the API's */
data class SchemaForm(val name: String = "", val description: String = "", val category: String = "", val miles: String = "", val days: String = "") {
    fun validate(): Result<AdminSchemaCreate> {
        fun problem(message: String) = Result.failure<AdminSchemaCreate>(IllegalArgumentException(message))
        if (name.isBlank()) return problem("Name is required")
        if (description.isBlank()) return problem("Description is required")
        if (category.isBlank()) return problem("Choose a category")
        if (miles.isNotBlank() && (Format.parse(miles) ?: 0.0) <= 0) return problem("The mileage interval must be above 0, or empty")
        if (days.isNotBlank() && (Format.parse(days) ?: 0.0) <= 0) return problem("The time interval must be above 0, or empty")
        return Result.success(AdminSchemaCreate(name.trim(), description.trim(), category, Format.parse(miles), Format.parse(days)))
    }

    companion object {
        fun of(s: MaintenanceSchema) = SchemaForm(
            s.name, s.description, s.category,
            s.defaultMileageInterval?.toLong()?.toString().orEmpty(), s.defaultTimeIntervalDays?.toLong()?.toString().orEmpty(),
        )
    }
}

@Composable
private fun SchemasTab(api: ApiClient) {
    var schemas by remember { mutableStateOf<List<MaintenanceSchema>?>(null) }
    var search by remember { mutableStateOf("") }
    var problem by remember { mutableStateOf<String?>(null) }
    // The type being edited, or null inside for a new one
    var editing by remember { mutableStateOf<Pair<MaintenanceSchema?, SchemaForm>?>(null) }
    val scope = rememberCoroutineScope()
    suspend fun load() = runCatching { call { api.admin.adminListSchemas() }.`data` }.onSuccess { schemas = it }.onFailure { problem = friendlyError(it, OFFLINE_ADMIN) }
    LaunchedEffect(Unit) { load() }

    val shown = schemas?.filter { it.name.contains(search.trim(), true) || it.category.contains(search.trim(), true) }
    LazyColumn(contentPadding = PaddingValues(16.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
        item { Field(search, { search = it }, "Search by name or category") }
        item { Button(onClick = { editing = null to SchemaForm() }) { Text("Add type") } }
        problem?.let { item { ErrorText(it) } }
        if (shown == null && problem == null) item { Text("Loading…") }
        if (shown?.isEmpty() == true) item { Text("No maintenance types found.") }
        items(shown.orEmpty(), key = { it.schemaId }) { schema ->
            Panel {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Column(Modifier.weight(1f)) {
                        Text(schema.name, style = MaterialTheme.typography.titleSmall)
                        Text(schema.category, style = MaterialTheme.typography.bodySmall)
                    }
                    Text(if (schema.isActive) "Active" else "Inactive", Modifier.padding(end = 8.dp), style = MaterialTheme.typography.labelMedium)
                    Switch(schema.isActive, { active ->
                        scope.launch {
                            problem = null
                            runCatching { call { api.admin.adminSetSchemaActive(schema.schemaId, AdminSchemaActive(active)) } }
                                .onSuccess { load() }.onFailure { problem = friendlyError(it, OFFLINE_ADMIN) }
                        }
                    }, Modifier.semantics { contentDescription = "${schema.name} active" })
                }
                Text(schema.description, style = MaterialTheme.typography.bodyMedium)
                val every = listOfNotNull(schema.defaultMileageInterval?.let(Format::miles), schema.defaultTimeIntervalDays?.let { "${Format.count(it)} days" })
                if (every.isNotEmpty()) Text("Every ${every.joinToString(" or ")}", style = MaterialTheme.typography.bodySmall)
                TextButton(onClick = { editing = schema to SchemaForm.of(schema) }) { Text("Edit") }
            }
        }
    }
    editing?.let { (schema, form) ->
        SchemaDialog(form, isNew = schema == null, onDismiss = { editing = null }) { body ->
            if (schema == null) {
                call { api.admin.adminCreateSchema(body) }
            } else {
                call { api.admin.adminUpdateSchema(schema.schemaId, AdminSchemaUpdate(body.name, body.description, body.category, body.defaultMileageInterval, body.defaultTimeIntervalDays)) }
            }
            editing = null
            load()
        }
    }
}

@Composable
private fun SchemaDialog(initial: SchemaForm, isNew: Boolean, onDismiss: () -> Unit, onSave: suspend (AdminSchemaCreate) -> Unit) {
    var form by remember { mutableStateOf(initial) }
    var problem by remember { mutableStateOf<String?>(null) }
    var saving by remember { mutableStateOf(false) }
    val scope = rememberCoroutineScope()
    AlertDialog(
        onDismissRequest = { if (!saving) onDismiss() },
        title = { Text(if (isNew) "Add maintenance type" else "Edit maintenance type") },
        text = {
            Column(Modifier.verticalScroll(rememberScrollState()), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                Field(form.name, { form = form.copy(name = it) }, "Name")
                Field(form.description, { form = form.copy(description = it) }, "Description", singleLine = false)
                Choice(form.category, CATEGORIES, { it.ifEmpty { "Choose a category" } }) { form = form.copy(category = it) }
                Field(form.miles, { form = form.copy(miles = it) }, "Every how many miles (optional)", NumberKeyboard)
                Field(form.days, { form = form.copy(days = it) }, "Every how many days (optional)", NumberKeyboard)
                problem?.let { ErrorText(it) }
            }
        },
        confirmButton = {
            TextButton(enabled = !saving, onClick = {
                form.validate().onFailure { problem = it.message }.onSuccess { body ->
                    scope.launch {
                        saving = true
                        problem = null
                        runCatching { onSave(body) }.onFailure { problem = friendlyError(it, OFFLINE_ADMIN) }
                        saving = false
                    }
                }
            }) { Text(if (saving) "Saving…" else "Save") }
        },
        dismissButton = { TextButton(enabled = !saving, onClick = onDismiss) { Text("Cancel") } },
    )
}

@Composable
private fun UsageTab(api: ApiClient) {
    var stats by remember { mutableStateOf<AdminStats?>(null) }
    var problem by remember { mutableStateOf<String?>(null) }
    LaunchedEffect(Unit) {
        runCatching { call { api.admin.adminStats() }.`data` }.onSuccess { stats = it }.onFailure { problem = friendlyError(it, OFFLINE_ADMIN) }
    }
    Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(16.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
        problem?.let { ErrorText(it) }
        val s = stats
        if (s == null) {
            if (problem == null) Text("Loading…")
            return@Column
        }
        listOf("Users" to s.totalUsers, "Active users" to s.activeUsers, "Vehicles" to s.totalVehicles, "Fill-ups" to s.totalFillups).chunked(2).forEach { pair ->
            Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                pair.forEach { (label, value) -> Figure(label, Format.count(value), Modifier.weight(1f)) }
            }
        }
        if (s.usageTrends.isNotEmpty()) Panel {
            val points = remember(s) { s.usageTrends.mapIndexed { i, t -> ChartPoint(i.toDouble(), Format.month(t.month), t.count.toDouble()) } }
            BarChart("Fill-ups per month", points, LocalDataColors.current.first, { Format.count(it) })
        }
    }
}
