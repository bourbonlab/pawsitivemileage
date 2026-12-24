package app.pawsitivemileage.ui

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.Button
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.dp
import app.pawsitivemileage.api.ApiClient
import app.pawsitivemileage.api.call
import app.pawsitivemileage.api.generated.models.Share
import app.pawsitivemileage.api.generated.models.ShareCreate
import app.pawsitivemileage.api.generated.models.SharePermission
import app.pawsitivemileage.data.GarageVehicle
import app.pawsitivemileage.ui.components.Choice
import app.pawsitivemileage.ui.components.ConfirmDialog
import app.pawsitivemileage.ui.components.ErrorText
import app.pawsitivemileage.ui.components.Field
import app.pawsitivemileage.ui.components.Panel
import app.pawsitivemileage.ui.components.ScrollScreen
import kotlinx.coroutines.launch

/** What can be chosen; the older `maintenance` level works like `fuel` and isn't offered */
private val LEVELS = listOf(SharePermission.READONLY, SharePermission.FUEL, SharePermission.FULL)

/** A permission's name, as the web app shows it */
fun permissionLabel(permission: String): String = when (permission) {
    "readonly" -> "Read only"
    "full" -> "Full access"
    else -> "Fuel & maintenance"
}

/** Who can use a vehicle you own */
@Composable
fun SharingScreen(vehicle: GarageVehicle, api: ApiClient, onBack: () -> Unit) {
    var shares by remember { mutableStateOf<List<Share>?>(null) }
    var email by remember { mutableStateOf("") }
    var level by remember { mutableStateOf(SharePermission.READONLY) }
    var busy by remember { mutableStateOf(false) }
    var problem by remember { mutableStateOf<String?>(null) }
    var removing by remember { mutableStateOf<Share?>(null) }
    val scope = rememberCoroutineScope()

    suspend fun load() { shares = call { api.sharing.listShares(vehicle.vehicleId) }.`data` }
    fun run(action: suspend () -> Any?) = scope.launch {
        busy = true
        problem = null
        runCatching {
            action()
            load()
        }.onFailure { problem = friendlyError(it, "You're offline. Connect to manage sharing.") }
        busy = false
    }
    LaunchedEffect(vehicle.vehicleId) { run {} }

    ScrollScreen("Sharing", onBack) {
        Text(vehicle.nickname, style = MaterialTheme.typography.titleMedium)
        Panel {
            Text("Share by email address. Fuel & maintenance lets someone add and edit records; full access also allows CSV import.", style = MaterialTheme.typography.bodyMedium)
            Field(email, { email = it }, "Email address", KeyboardOptions(keyboardType = KeyboardType.Email))
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically) {
                Choice(level, LEVELS, { permissionLabel(it.value) }, enabled = !busy) { level = it }
                Button(enabled = !busy && email.isNotBlank(), onClick = {
                    run {
                        call { api.sharing.shareVehicle(vehicle.vehicleId, ShareCreate(email.trim().lowercase(), level)) }
                        email = ""
                        level = SharePermission.READONLY
                    }
                }) { Text("Share") }
            }
        }
        problem?.let { ErrorText(it) }
        val list = shares
        when {
            list == null -> if (problem == null) Text("Loading…")
            list.isEmpty() -> Text("No one else has access to this vehicle.")
            else -> list.forEach { share ->
                Panel {
                    Text(share.sharedEmail, style = MaterialTheme.typography.titleSmall)
                    Row(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically) {
                        // Sharing again with the same address changes its permission
                        Choice(share.permission, LEVELS, { permissionLabel(it.value) }, enabled = !busy) { chosen ->
                            if (chosen != share.permission) run { call { api.sharing.shareVehicle(vehicle.vehicleId, ShareCreate(share.sharedEmail, chosen)) } }
                        }
                        TextButton(enabled = !busy, onClick = { removing = share }) { Text("Remove") }
                    }
                }
            }
        }
    }
    removing?.let { share ->
        ConfirmDialog(
            title = "Stop sharing?",
            text = "${share.sharedEmail} loses access to ${vehicle.nickname}. Records they added stay.",
            confirm = "Remove",
            onConfirm = { removing = null; run { call { api.sharing.unshareVehicle(vehicle.vehicleId, share.shareId) } } },
            onDismiss = { removing = null },
        )
    }
}
