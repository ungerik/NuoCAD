//! A body and what is known of it. Nothing changes a body once it is made.

use crate::fault::Result;
use nuocad_kernel_api::Vec3;
use nuocad_kernel_occt::Shape;
use std::cell::OnceCell;

pub struct Body {
    pub shape: Shape,
    /// The volume and its centre: what one boolean made is measured as a body, and the next one changes it.
    volume: OnceCell<(f64, Vec3)>,
}

impl Body {
    pub fn of(shape: Shape) -> Self {
        Self { shape, volume: OnceCell::new() }
    }

    pub fn volume(&self) -> Result<(f64, Vec3)> {
        if let Some(known) = self.volume.get() {
            return Ok(*known);
        }
        let found = crate::measure::volume_of(&self.shape)?;
        Ok(*self.volume.get_or_init(|| found))
    }

    /// How thick it is: its volume by its area (mm).
    pub fn thickness(&self) -> Result<f64> {
        Ok(self.volume()?.0 / self.shape.area()?)
    }
}
