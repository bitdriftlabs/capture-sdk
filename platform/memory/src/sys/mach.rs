// capture-sdk - bitdrift's client SDK
// Copyright Bitdrift, Inc. All rights reserved.
//
// Use of this source code is governed by a source available license that can be found in the
// LICENSE file or at:
// https://polyformproject.org/wp-content/uploads/2020/06/PolyForm-Shield-1.0.0.txt
use bd_apple_runtime::TaskMemory;
use libc::{kern_return_t, mach_msg_type_number_t, mach_port_t, natural_t, vm_size_t};

/// From `<mach/kern_return.h>`.
pub const KERN_SUCCESS: kern_return_t = 0;
pub const KERN_INVALID_ADDRESS: kern_return_t = 1;

/// From `<time.h>`.
const CLOCK_UPTIME_RAW: libc::clockid_t = 8;

unsafe extern "C" {
  /// From `<time.h>`.
  fn clock_gettime_nsec_np(clock_id: libc::clockid_t) -> u64;

  /// From `<mach/vm_page_size.h>`.
  static vm_kernel_page_size: vm_size_t;
  /// From `<mach/mach_init.h>`.
  static mach_task_self_: mach_port_t;

  /// From `<os/proc.h>`.
  #[cfg(target_os = "ios")]
  fn os_proc_available_memory() -> usize;
}

pub fn task_self() -> mach_port_t {
  // SAFETY: reads the task port the runtime initializes before main.
  unsafe { mach_task_self_ }
}

/// The size of a kernel info struct in naturals, as the info calls count it.
#[allow(clippy::cast_possible_truncation)]
pub const fn count_of<T>() -> mach_msg_type_number_t {
  (size_of::<T>() / size_of::<natural_t>()) as mach_msg_type_number_t
}

/// Copies `destination.len()` bytes from `address`, failing instead of faulting when any of them
/// is unmapped.
pub fn read_memory(address: usize, destination: &mut [u8]) -> bool {
  !destination.is_empty() && TaskMemory.read(address as u64, destination)
}

pub fn now_ns() -> u64 {
  // SAFETY: no pointers involved.
  unsafe { clock_gettime_nsec_np(CLOCK_UPTIME_RAW) }
}

pub fn kernel_page_size() -> u64 {
  // SAFETY: a constant the kernel publishes before main.
  unsafe { vm_kernel_page_size as u64 }
}

pub fn page_size() -> usize {
  // SAFETY: a constant the kernel publishes before main.
  unsafe { libc::vm_page_size }
}

#[cfg(target_os = "ios")]
pub fn available_memory() -> u64 {
  // SAFETY: no pointers involved.
  unsafe { os_proc_available_memory() as u64 }
}

#[cfg(not(target_os = "ios"))]
pub const fn available_memory() -> u64 {
  0
}
