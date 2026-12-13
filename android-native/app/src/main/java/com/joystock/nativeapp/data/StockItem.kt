package com.joystock.nativeapp.data

import androidx.room.Entity
import androidx.room.PrimaryKey

@Entity(tableName = "stock_items")
data class StockItem(
    @PrimaryKey(autoGenerate = true) val id: Long = 0,
    val name: String,
    val barcode: String = "",
    val supplier: String = "",
    val purchasePrice: Double,
    val sellingPrice: Double,
    val quantity: Int,
    val createdAt: Long = System.currentTimeMillis()
)
