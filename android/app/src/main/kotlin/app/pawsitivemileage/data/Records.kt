package app.pawsitivemileage.data

import app.pawsitivemileage.api.ApiClient
import app.pawsitivemileage.api.call
import app.pawsitivemileage.api.generated.apis.FillUpsApi
import app.pawsitivemileage.api.generated.apis.MaintenanceApi
import app.pawsitivemileage.api.generated.models.Fillup
import app.pawsitivemileage.api.generated.models.FillupUpdate
import app.pawsitivemileage.api.generated.models.MaintenanceRecord
import app.pawsitivemileage.api.generated.models.MaintenanceSchema
import app.pawsitivemileage.api.generated.models.MaintenanceUpdate
import app.pawsitivemileage.api.generated.models.Reminder
import kotlinx.serialization.builtins.ListSerializer

/**
 * Reading and editing a vehicle's fill-ups and maintenance. Lists come whole and newest first,
 * because the dash, sorting and the map need every record; they, the reminders and the
 * maintenance types are kept on the device for offline viewing. Edits and deletes need a
 * connection and send If-Match (#25), so a record changed elsewhere comes back as a 409 instead
 * of being overwritten.
 */
class Records(private val api: () -> ApiClient, private val snapshots: SnapshotCache? = null) {
    // The lists loaded so far, by vehicle, so other screens open with what the list showed
    private val fillups = mutableMapOf<String, List<Fillup>>()
    private val maintenance = mutableMapOf<String, List<MaintenanceRecord>>()

    fun fillup(id: String): Fillup? = fillups.values.firstNotNullOfOrNull { list -> list.find { it.fillupId == id } }
    fun maintenanceRecord(id: String): MaintenanceRecord? = maintenance.values.firstNotNullOfOrNull { list -> list.find { it.recordId == id } }

    /** What's loaded already; null before the first load */
    fun loadedFillups(vehicleId: String): List<Fillup>? = fillups[vehicleId]
    fun loadedMaintenance(vehicleId: String): List<MaintenanceRecord>? = maintenance[vehicleId]

    /** Forget everything loaded (sign-out) */
    fun clear() {
        fillups.clear()
        maintenance.clear()
    }

    /** Station names used before on this vehicle, with where: for pre-filling the station field */
    fun stations(vehicleId: String): List<Triple<Double, Double, String>> =
        fillups[vehicleId].orEmpty().mapNotNull { station(it.locationLat, it.locationLng, it.stationName) } +
            maintenance[vehicleId].orEmpty().mapNotNull { station(it.locationLat, it.locationLng, it.stationName) }

    private fun station(lat: Double?, lng: Double?, name: String?) =
        if (lat != null && lng != null && !name.isNullOrBlank()) Triple(lat, lng, name) else null

    suspend fun fillups(vehicleId: String): Loaded<List<Fillup>> =
        cached("all-fillups-$vehicleId", ListSerializer(Fillup.serializer())) {
            call { api().fillups.listFillups(vehicleId, order = FillUpsApi.OrderListFillups.DESC) }.`data`
        }.also { fillups[vehicleId] = it.value }

    suspend fun maintenance(vehicleId: String): Loaded<List<MaintenanceRecord>> =
        cached("all-maintenance-$vehicleId", ListSerializer(MaintenanceRecord.serializer())) {
            call { api().maintenance.listMaintenance(vehicleId, order = MaintenanceApi.OrderListMaintenance.DESC) }.`data`
        }.also { maintenance[vehicleId] = it.value }

    suspend fun reminders(vehicleId: String): Loaded<List<Reminder>> =
        cached("reminders-$vehicleId", ListSerializer(Reminder.serializer())) { call { api().maintenance.listReminders(vehicleId) }.`data` }

    suspend fun schemas(vehicleId: String): Loaded<List<MaintenanceSchema>> =
        cached("schemas-$vehicleId", ListSerializer(MaintenanceSchema.serializer())) { call { api().maintenance.listVehicleSchemas(vehicleId) }.`data` }

    suspend fun updateFillup(current: Fillup, update: FillupUpdate): Fillup =
        call { api().fillups.updateFillup(current.vehicleId, current.fillupId, update, ifMatch = etag(current.updatedAt)) }.`data`
            .also { saved -> fillups.computeIfPresent(saved.vehicleId) { _, list -> list.map { if (it.fillupId == saved.fillupId) saved else it } } }

    suspend fun deleteFillup(current: Fillup) {
        call { api().fillups.deleteFillup(current.vehicleId, current.fillupId) }
        fillups.computeIfPresent(current.vehicleId) { _, list -> list.filterNot { it.fillupId == current.fillupId } }
    }

    suspend fun updateMaintenance(current: MaintenanceRecord, update: MaintenanceUpdate): MaintenanceRecord =
        call { api().maintenance.updateMaintenance(current.vehicleId, current.recordId, update, ifMatch = etag(current.updatedAt)) }.`data`
            .also { saved -> maintenance.computeIfPresent(saved.vehicleId) { _, list -> list.map { if (it.recordId == saved.recordId) saved else it } } }

    suspend fun deleteMaintenance(current: MaintenanceRecord) {
        call { api().maintenance.deleteMaintenance(current.vehicleId, current.recordId) }
        maintenance.computeIfPresent(current.vehicleId) { _, list -> list.filterNot { it.recordId == current.recordId } }
    }

    private suspend fun <T> cached(key: String, serializer: kotlinx.serialization.KSerializer<T>, fetch: suspend () -> T): Loaded<T> =
        if (snapshots != null) snapshots.load(key, serializer, fetch) else Loaded(fetch())

    companion object {
        /** The ETag the API sends for a record is its updatedAt, quoted */
        fun etag(updatedAt: String) = "\"$updatedAt\""
    }
}
