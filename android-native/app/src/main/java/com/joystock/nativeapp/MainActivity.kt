package com.joystock.nativeapp

import android.os.Bundle
import android.widget.Toast
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Add
import androidx.compose.material.icons.filled.Inventory2
import androidx.compose.material.icons.filled.SpaceDashboard
import androidx.compose.material3.Button
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.NavigationBar
import androidx.compose.material3.NavigationBarItem
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TopAppBar
import androidx.compose.runtime.Composable
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.unit.dp
import com.joystock.nativeapp.data.StockDatabase
import com.joystock.nativeapp.data.StockItem
import kotlinx.coroutines.launch
import java.text.NumberFormat
import java.util.Locale

class MainActivity : ComponentActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        val dao = StockDatabase.get(applicationContext).stockDao()
        setContent {
            MaterialTheme {
                Surface(modifier = Modifier.fillMaxSize()) {
                    StockManagerApp(dao = dao)
                }
            }
        }
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun StockManagerApp(dao: com.joystock.nativeapp.data.StockDao) {
    var page by rememberSaveable { mutableStateOf("Home") }
    val products by dao.observeAll().collectAsState(initial = emptyList())
    val scope = rememberCoroutineScope()
    val context = LocalContext.current
    val currency = remember { NumberFormat.getCurrencyInstance(Locale("en", "IN")) }

    Scaffold(
        topBar = {
            TopAppBar(
                title = {
                    Column {
                        Text("JOY STOCK MANAGER", fontWeight = FontWeight.Bold)
                        Text("LOMROR LIGHT HOUSE", style = MaterialTheme.typography.labelSmall)
                    }
                }
            )
        },
        bottomBar = {
            NavigationBar {
                NavigationBarItem(
                    selected = page == "Home",
                    onClick = { page = "Home" },
                    icon = { androidx.compose.material3.Icon(Icons.Default.SpaceDashboard, null) },
                    label = { Text("Home") }
                )
                NavigationBarItem(
                    selected = page == "Inventory",
                    onClick = { page = "Inventory" },
                    icon = { androidx.compose.material3.Icon(Icons.Default.Inventory2, null) },
                    label = { Text("Inventory") }
                )
                NavigationBarItem(
                    selected = page == "Add",
                    onClick = { page = "Add" },
                    icon = { androidx.compose.material3.Icon(Icons.Default.Add, null) },
                    label = { Text("Add item") }
                )
            }
        }
    ) { padding ->
        when (page) {
            "Home" -> Dashboard(products, currency, Modifier.padding(padding))
            "Inventory" -> InventoryPage(
                products = products,
                currency = currency,
                onDelete = { item -> scope.launch { dao.delete(item) } },
                modifier = Modifier.padding(padding)
            )
            else -> AddItemPage(
                modifier = Modifier.padding(padding),
                onSave = { item ->
                    scope.launch {
                        dao.insert(item)
                        Toast.makeText(
                            context,
                            "Item saved",
                            Toast.LENGTH_SHORT
                        ).show()
                        page = "Inventory"
                    }
                }
            )
        }
    }
}

@Composable
private fun Dashboard(products: List<StockItem>, currency: NumberFormat, modifier: Modifier = Modifier) {
    val units = products.sumOf { it.quantity }
    val cost = products.sumOf { it.purchasePrice * it.quantity }
    val retail = products.sumOf { it.sellingPrice * it.quantity }
    Column(
        modifier = modifier.fillMaxSize().padding(18.dp),
        verticalArrangement = Arrangement.spacedBy(14.dp)
    ) {
        Text("Shop overview", style = MaterialTheme.typography.headlineMedium, fontWeight = FontWeight.Bold)
        Text("Your stock position at a glance.", color = MaterialTheme.colorScheme.onSurfaceVariant)
        Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
            MetricCard("Products", products.size.toString(), Modifier.weight(1f))
            MetricCard("Units", units.toString(), Modifier.weight(1f))
        }
        Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
            MetricCard("Stock cost", currency.format(cost), Modifier.weight(1f))
            MetricCard("Retail value", currency.format(retail), Modifier.weight(1f))
        }
        Card(colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.primaryContainer)) {
            Column(Modifier.padding(16.dp)) {
                Text("Getting started", fontWeight = FontWeight.Bold)
                Text("Add your first product to begin tracking stock, purchase cost and selling value.")
            }
        }
    }
}

@Composable
private fun MetricCard(title: String, value: String, modifier: Modifier = Modifier) {
    Card(modifier = modifier) {
        Column(Modifier.padding(14.dp)) {
            Text(title, style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
            Spacer(Modifier.height(8.dp))
            Text(value, style = MaterialTheme.typography.titleLarge, fontWeight = FontWeight.Bold)
        }
    }
}

@Composable
private fun InventoryPage(
    products: List<StockItem>,
    currency: NumberFormat,
    onDelete: (StockItem) -> Unit,
    modifier: Modifier = Modifier
) {
    Column(modifier = modifier.fillMaxSize().padding(horizontal = 16.dp)) {
        Text("Inventory", style = MaterialTheme.typography.headlineMedium, fontWeight = FontWeight.Bold, modifier = Modifier.padding(vertical = 16.dp))
        if (products.isEmpty()) {
            Text("No products yet. Use Add item to create your first stock record.")
        } else {
            LazyColumn(contentPadding = PaddingValues(bottom = 20.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                items(products, key = { it.id }) { product ->
                    Card {
                        Column(Modifier.fillMaxWidth().padding(14.dp), verticalArrangement = Arrangement.spacedBy(5.dp)) {
                            Text(product.name, style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.Bold)
                            Text("Qty: ${product.quantity}  •  Barcode: ${product.barcode.ifBlank { "Not set" }}")
                            Text("Buy ${currency.format(product.purchasePrice)}  |  Sell ${currency.format(product.sellingPrice)}")
                            if (product.supplier.isNotBlank()) Text("Supplier: ${product.supplier}")
                            Row(horizontalArrangement = Arrangement.End, modifier = Modifier.fillMaxWidth()) {
                                OutlinedButton(onClick = { onDelete(product) }) { Text("Delete") }
                            }
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun AddItemPage(
    modifier: Modifier = Modifier,
    onSave: (StockItem) -> Unit
) {
    var name by rememberSaveable { mutableStateOf("") }
    var barcode by rememberSaveable { mutableStateOf("") }
    var supplier by rememberSaveable { mutableStateOf("") }
    var buy by rememberSaveable { mutableStateOf("") }
    var sell by rememberSaveable { mutableStateOf("") }
    var quantity by rememberSaveable { mutableStateOf("1") }
    val valid = name.isNotBlank() && (buy.toDoubleOrNull() ?: -1.0) >= 0.0 &&
        (sell.toDoubleOrNull() ?: -1.0) >= 0.0 && (quantity.toIntOrNull() ?: 0) > 0

    Column(
        modifier = modifier.fillMaxSize().padding(16.dp),
        verticalArrangement = Arrangement.spacedBy(10.dp)
    ) {
        Text("Add product", style = MaterialTheme.typography.headlineMedium, fontWeight = FontWeight.Bold)
        OutlinedTextField(name, { name = it }, label = { Text("Product name *") }, modifier = Modifier.fillMaxWidth(), singleLine = true)
        OutlinedTextField(barcode, { barcode = it }, label = { Text("Barcode (optional)") }, modifier = Modifier.fillMaxWidth(), singleLine = true)
        OutlinedTextField(supplier, { supplier = it }, label = { Text("Supplier (optional)") }, modifier = Modifier.fillMaxWidth(), singleLine = true)
        OutlinedTextField(buy, { buy = it }, label = { Text("Purchase price (₹) *") }, keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Decimal), modifier = Modifier.fillMaxWidth(), singleLine = true)
        OutlinedTextField(sell, { sell = it }, label = { Text("Selling price (₹) *") }, keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Decimal), modifier = Modifier.fillMaxWidth(), singleLine = true)
        OutlinedTextField(quantity, { quantity = it }, label = { Text("Quantity *") }, keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Number), modifier = Modifier.fillMaxWidth(), singleLine = true)
        Button(
            onClick = {
                onSave(
                    StockItem(
                        name = name.trim(),
                        barcode = barcode.trim(),
                        supplier = supplier.trim(),
                        purchasePrice = buy.toDouble(),
                        sellingPrice = sell.toDouble(),
                        quantity = quantity.toInt()
                    )
                )
                name = ""; barcode = ""; supplier = ""; buy = ""; sell = ""; quantity = "1"
            },
            enabled = valid,
            modifier = Modifier.fillMaxWidth()
        ) { Text("Save product") }
        Text("Saved locally on this device. Cloud sync will be added in the next integration stage.", style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
    }
}
