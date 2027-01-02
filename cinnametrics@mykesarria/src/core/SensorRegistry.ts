namespace CinnaMetrics {
  export class SensorRegistry {
    private readonly sensors = new Map<string, SensorDefinition>();

    replaceProviderSensors(providerId: string, definitions: readonly SensorDefinition[]): void {
      for (const [id, sensor] of this.sensors) {
        if (sensor.providerId === providerId) this.sensors.delete(id);
      }

      for (const definition of definitions) {
        this.sensors.set(definition.id, definition);
      }
    }

    getByProvider(providerId: string): readonly SensorDefinition[] {
      return Array.from(this.sensors.values()).filter((sensor) => sensor.providerId === providerId);
    }

    getAll(): readonly SensorDefinition[] {
      return Array.from(this.sensors.values());
    }
  }
}
