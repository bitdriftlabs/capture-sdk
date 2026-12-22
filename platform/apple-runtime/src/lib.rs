// capture-sdk - bitdrift's client SDK
// Copyright Bitdrift, Inc. All rights reserved.
//
// Use of this source code is governed by a source available license that can be found in the
// LICENSE file or at:
// https://polyformproject.org/wp-content/uploads/2020/06/PolyForm-Shield-1.0.0.txt

//! Apple task inspection shared by SDK capture components.
#![no_std]
#![cfg(target_vendor = "apple")]

mod task_memory;
pub use task_memory::TaskMemory;

#[cfg(target_arch = "aarch64")]
pub mod aarch64;
