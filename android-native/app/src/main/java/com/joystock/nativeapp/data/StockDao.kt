package com.joystock.nativeapp.data

import androidx.room.Dao
import androidx.room.Delete
import androidx.room.Insert
import androidx.room.OnConflictStrategy
import androidx.room.Query
import kotlinx.coroutines.flow.Flow

@Dao
interface StockDao {
    @Query("SELECT * FROM stock_items ORDER BY name COLLATE NOCASE ASC")
    fun observeAll(): Flow<List<StockItem>>

    @Insert(onConflict = OnConflictStrategy.ABORT)
    suspend fun insert(item: StockItem)

    @Delete
    suspend fun delete(item: StockItem)

    @Query("SELECT COUNT(*) FROM stock_items")
    fun observeCount(): Flow<Int>
}
