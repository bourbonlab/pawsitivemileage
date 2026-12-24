package app.pawsitivemileage

import android.graphics.Color
import android.net.Uri
import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.SystemBarStyle
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.rememberCoroutineScope
import androidx.lifecycle.lifecycleScope
import androidx.navigation.NavBackStackEntry
import androidx.navigation.NavType
import androidx.navigation.compose.NavHost
import androidx.navigation.compose.composable
import androidx.navigation.compose.rememberNavController
import androidx.navigation.navArgument
import app.pawsitivemileage.api.ApiClient
import app.pawsitivemileage.auth.SessionState
import app.pawsitivemileage.data.GarageVehicle
import app.pawsitivemileage.ui.AccountScreen
import app.pawsitivemileage.ui.AdminScreen
import app.pawsitivemileage.ui.AnalyticsScreen
import app.pawsitivemileage.ui.ExportScreen
import app.pawsitivemileage.ui.FillupDetailScreen
import app.pawsitivemileage.ui.FillupFormScreen
import app.pawsitivemileage.ui.GarageScreen
import app.pawsitivemileage.ui.ImportScreen
import app.pawsitivemileage.ui.LaunchedEffectOnce
import app.pawsitivemileage.ui.MaintenanceDetailScreen
import app.pawsitivemileage.ui.MaintenanceFormScreen
import app.pawsitivemileage.ui.SharingScreen
import app.pawsitivemileage.ui.SignInScreen
import app.pawsitivemileage.ui.VehicleActions
import app.pawsitivemileage.ui.VehicleFormScreen
import app.pawsitivemileage.ui.VehicleScreen
import app.pawsitivemileage.ui.theme.PawsitiveTheme
import app.pawsitivemileage.ui.theme.isDark
import kotlinx.coroutines.launch

class MainActivity : ComponentActivity() {
    private val container by lazy { (application as PawsitiveApp).container }
    private val signInError = mutableStateOf<String?>(null)

    private val signIn = registerForActivityResult(ActivityResultContracts.StartActivityForResult()) { result ->
        lifecycleScope.launch {
            runCatching { container.auth.completeSignIn(result.data) }
                .onFailure { signInError.value = it.message ?: "Sign-in failed" }
        }
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        enableEdgeToEdge()
        lifecycleScope.launch { container.auth.start() }

        setContent {
            val theme by container.settings.theme.collectAsState()
            val dark = theme.isDark()
            // The system bars' icons follow the app's theme, not only the phone's
            LaunchedEffect(dark) {
                val bars = SystemBarStyle.auto(Color.TRANSPARENT, Color.TRANSPARENT) { dark }
                enableEdgeToEdge(bars, bars)
            }
            PawsitiveTheme(dark) {
                val session by container.auth.state.collectAsState()
                val error by signInError
                val scope = rememberCoroutineScope()
                val nav = rememberNavController()

                if (session != SessionState.SignedIn) {
                    SignInScreen(
                        state = session,
                        error = error,
                        onSignIn = { signInError.value = null; signIn.launch(container.auth.signInIntent()) },
                        onRetry = { scope.launch { container.auth.start() } },
                    )
                    return@PawsitiveTheme
                }
                LaunchedEffect(Unit) { signInError.value = null }

                // The vehicle travels in the route as JSON (nickname, permission), so screens need no lookup
                fun vehicleRoute(v: GarageVehicle) = "vehicle?v=${Uri.encode(ApiClient.json.encodeToString(GarageVehicle.serializer(), v))}"
                fun NavBackStackEntry.vehicle() = ApiClient.json.decodeFromString(GarageVehicle.serializer(), arguments?.getString("v").orEmpty())
                val vArg = listOf(navArgument("v") { type = NavType.StringType })
                val back: () -> Unit = { nav.popBackStack() }

                NavHost(nav, startDestination = "garage") {
                    composable("garage") {
                        GarageScreen(
                            vehicles = container.vehicles,
                            records = container.records,
                            onOpen = { nav.navigate(vehicleRoute(it)) },
                            onAddVehicle = { nav.navigate("vehicle-form") },
                            onAccount = { nav.navigate("account") },
                        )
                    }
                    composable("account") {
                        AccountScreen(
                            api = container.api,
                            settings = container.settings,
                            siteUrl = BuildConfig.SITE_URL,
                            onAdmin = { nav.navigate("admin") },
                            onSignOut = { scope.launch { container.signOut() } },
                            onDeleteAccount = { container.deleteAccount(); signInError.value = "Your account was deleted." },
                            onBack = back,
                        )
                    }
                    composable("vehicle?v={v}", arguments = vArg) { entry ->
                        val v = entry.vehicle()
                        val route = vehicleRoute(v).substringAfter('?')
                        VehicleScreen(
                            v, container.records, container.queue,
                            VehicleActions(
                                onAddFillup = { nav.navigate("fillup?vehicleId=${v.vehicleId}") },
                                onOpenFillup = { nav.navigate("fillup-detail?$route&id=${it.fillupId}") },
                                onAddMaintenance = { nav.navigate("maintenance?vehicleId=${v.vehicleId}") },
                                onOpenMaintenance = { nav.navigate("maintenance-detail?$route&id=${it.recordId}") },
                                onAnalytics = { nav.navigate("analytics?$route") },
                                onExport = { nav.navigate("export?$route") },
                                onImport = { nav.navigate("import?$route") },
                                onSharing = { nav.navigate("sharing?$route") },
                                onEditVehicle = { nav.navigate("vehicle-form?id=${v.vehicleId}") },
                                onBack = back,
                            ),
                        )
                    }
                    composable("analytics?v={v}", arguments = vArg) { AnalyticsScreen(it.vehicle(), container.api, container.outbox, back) }
                    composable("export?v={v}", arguments = vArg) { ExportScreen(it.vehicle(), container.transfers, back) }
                    composable("import?v={v}", arguments = vArg) { ImportScreen(it.vehicle(), container.transfers, container.attachments, back) }
                    composable("sharing?v={v}", arguments = vArg) { SharingScreen(it.vehicle(), container.api, back) }
                    composable("admin") { AdminScreen(container.api, back) }

                    val detailArgs = vArg + navArgument("id") { type = NavType.StringType }
                    composable("fillup-detail?v={v}&id={id}", arguments = detailArgs) { entry ->
                        val v = entry.vehicle()
                        val fillup = container.records.fillup(entry.arguments?.getString("id").orEmpty())
                        val edit = { nav.navigate("fillup?vehicleId=${v.vehicleId}&id=${fillup?.fillupId}") }
                        // Missing after it's deleted, or when the app was restarted: the vehicle's list has the rest
                        if (fillup == null) LaunchedEffectOnce(back) else FillupDetailScreen(fillup, edit.takeIf { v.canEditFuel }, back)
                    }
                    composable("maintenance-detail?v={v}&id={id}", arguments = detailArgs) { entry ->
                        val v = entry.vehicle()
                        val record = container.records.maintenanceRecord(entry.arguments?.getString("id").orEmpty())
                        val edit = { nav.navigate("maintenance?vehicleId=${v.vehicleId}&id=${record?.recordId}") }
                        if (record == null) LaunchedEffectOnce(back) else MaintenanceDetailScreen(record, edit.takeIf { v.canEditMaintenance }, back)
                    }
                    val recordArgs = listOf(
                        navArgument("vehicleId") { type = NavType.StringType },
                        navArgument("id") { type = NavType.StringType; nullable = true; defaultValue = null },
                    )
                    composable("fillup?vehicleId={vehicleId}&id={id}", arguments = recordArgs) { entry ->
                        FillupFormScreen(
                            entry.arguments?.getString("vehicleId").orEmpty(), entry.arguments?.getString("id"),
                            container.records, container.queue, container.attachments, container.locations, onDone = back,
                        )
                    }
                    composable("maintenance?vehicleId={vehicleId}&id={id}", arguments = recordArgs) { entry ->
                        MaintenanceFormScreen(
                            entry.arguments?.getString("vehicleId").orEmpty(), entry.arguments?.getString("id"),
                            container.records, container.queue, container.attachments, container.locations, onDone = back,
                        )
                    }
                    composable(
                        "vehicle-form?id={id}",
                        arguments = listOf(navArgument("id") { type = NavType.StringType; nullable = true; defaultValue = null }),
                    ) { entry ->
                        val id = entry.arguments?.getString("id")
                        VehicleFormScreen(id, container.vehicles, container.attachments) { saved ->
                            // A new vehicle, or one just archived, is best seen from the garage
                            if (saved != null && id != null) nav.popBackStack("garage", inclusive = false) else back()
                        }
                    }
                }
            }
        }
    }
}
